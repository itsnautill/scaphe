<script lang="ts">
  // Global in-app right-click menu. It suppresses the WebView menu everywhere
  // and shows fitting actions: text fields get Cut / Copy / Paste / Select all,
  // links get Open / Copy link, selected text gets Copy. Timetable cells keep
  // their own menu (ContextMenu.svelte) and stop the event first.
  import { tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { isTauri } from '$lib/platform';
  import Icon from './Icon.svelte';

  interface Item {
    id: string;
    label: string;
    icon: string;
    shortcut?: string;
    disabled?: boolean;
    danger?: boolean;
    run: () => void;
  }

  type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

  let open = $state(false);
  let items = $state<Item[]>([]);
  let pos = $state({ left: 0, top: 0 });
  let menuEl = $state<HTMLDivElement | null>(null);
  let prevFocus: HTMLElement | null = null;

  const NON_TEXT_INPUTS = new Set([
    'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image',
    'range', 'color', 'date', 'time', 'month', 'week'
  ]);

  function editableOf(target: HTMLElement): Editable | null {
    if (target instanceof HTMLTextAreaElement) return target.readOnly ? null : target;
    if (target instanceof HTMLInputElement) {
      if (NON_TEXT_INPUTS.has(target.type)) return null;
      return target.readOnly || target.disabled ? null : target;
    }
    const ce = target.closest('[contenteditable="true"]') as HTMLElement | null;
    return ce;
  }

  function isTextField(el: Editable): el is HTMLInputElement | HTMLTextAreaElement {
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  }

  function selectedText(el: Editable): string {
    if (isTextField(el)) {
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      return el.value.slice(start, end);
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return '';
    return sel.toString();
  }

  async function writeClipboard(text: string): Promise<boolean> {
    try {
      if (isTauri()) await invoke('clipboard_write_text', { text });
      else await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  async function readClipboard(): Promise<string> {
    try {
      if (isTauri()) return await invoke<string>('clipboard_read_text');
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  }

  function replaceSelection(el: Editable, text: string) {
    el.focus();
    if (isTextField(el)) {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      el.setRangeText(text, start, end, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    document.execCommand('insertText', false, text);
  }

  function selectAll(el: Editable) {
    el.focus();
    if (isTextField(el)) el.select();
    else document.execCommand('selectAll');
  }

  function focusItem(index: number) {
    if (!menuEl) return;
    const list = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)'));
    if (!list.length) return;
    const next = ((index % list.length) + list.length) % list.length;
    list[next].focus({ preventScroll: true });
  }

  function moveFocus(delta: number) {
    if (!menuEl) return;
    const list = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)'));
    if (!list.length) return;
    const current = list.indexOf(document.activeElement as HTMLButtonElement);
    focusItem((current === -1 ? 0 : current + delta + list.length) % list.length);
  }

  function close(restoreFocus = true) {
    if (!open) return;
    const target = prevFocus;
    prevFocus = null;
    open = false;
    items = [];
    if (restoreFocus && target && document.contains(target)) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  function runItem(item: Item) {
    if (item.disabled) return;
    const target = prevFocus;
    close(true);
    void item.run();
    // Keep the caret in the field after Cut / Copy / Paste / Select all.
    if (target && document.contains(target) && target.matches('input, textarea, [contenteditable="true"]')) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  async function openMenu(e: MouseEvent, list: Item[], focusTarget: HTMLElement | null) {
    e.preventDefault();
    close(false);
    if (!list.length) return;
    prevFocus = focusTarget ?? (document.activeElement as HTMLElement | null);
    items = list;
    pos = { left: e.clientX, top: e.clientY };
    open = true;
    await tick();
    const r = menuEl?.getBoundingClientRect();
    if (r) {
      let left = e.clientX;
      let top = e.clientY;
      if (left + r.width > window.innerWidth - 8) left = e.clientX - r.width;
      if (top + r.height > window.innerHeight - 8) top = e.clientY - r.height;
      left = Math.max(8, Math.min(left, window.innerWidth - r.width - 8));
      top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
      pos = { left, top };
    }
    focusItem(0);
  }

  function onContextMenu(e: MouseEvent) {
    // The timetable sets its own menu and calls stopPropagation, so this
    // handler only sees everything else (including dialogs and settings).
    e.preventDefault();
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const editable = editableOf(target);
    if (editable) {
      // Right-clicking a text field should act on that field.
      editable.focus({ preventScroll: true });
      const password = editable instanceof HTMLInputElement && editable.type === 'password';
      const hasSelection = selectedText(editable).length > 0;
      const list: Item[] = [
        {
          id: 'cut',
          label: 'Cut',
          icon: 'scissors',
          shortcut: 'Ctrl+X',
          disabled: password || !hasSelection,
          run: () => {
            const text = selectedText(editable);
            void writeClipboard(text).then((ok) => { if (ok) replaceSelection(editable, ''); });
          }
        },
        {
          id: 'copy',
          label: 'Copy',
          icon: 'copy',
          shortcut: 'Ctrl+C',
          disabled: password || !hasSelection,
          run: () => { void writeClipboard(selectedText(editable)); }
        },
        {
          id: 'paste',
          label: 'Paste',
          icon: 'paste',
          shortcut: 'Ctrl+V',
          run: () => { void readClipboard().then((text) => { if (text) replaceSelection(editable, text); }); }
        },
        {
          id: 'selectAll',
          label: 'Select all',
          icon: 'text-select',
          shortcut: 'Ctrl+A',
          run: () => selectAll(editable)
        }
      ];
      void openMenu(e, list, editable);
      return;
    }

    const link = target.closest('a[href]') as HTMLAnchorElement | null;
    if (link) {
      const href = link.href;
      const list: Item[] = [
        {
          id: 'openLink',
          label: 'Open link',
          icon: 'external-link',
          run: () => {
            if (isTauri()) {
              import('@tauri-apps/plugin-opener').then((m) => m.openUrl(href)).catch(() => undefined);
            } else {
              window.open(href, '_blank', 'noopener,noreferrer');
            }
          }
        },
        {
          id: 'copyLink',
          label: 'Copy link address',
          icon: 'link',
          run: () => { void writeClipboard(href); }
        }
      ];
      void openMenu(e, list, document.activeElement as HTMLElement | null);
      return;
    }

    const selection = window.getSelection()?.toString() ?? '';
    if (selection.trim().length > 0) {
      const list: Item[] = [
        {
          id: 'copySelection',
          label: 'Copy',
          icon: 'copy',
          shortcut: 'Ctrl+C',
          run: () => { void writeClipboard(selection); }
        }
      ];
      void openMenu(e, list, document.activeElement as HTMLElement | null);
    }
    // Nothing suitable to do: the WebView menu stays suppressed.
  }

  function onPointerDown(e: PointerEvent) {
    if (!open) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.text-context-menu')) return;
    close(false);
  }

  function onKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      moveFocus(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveFocus(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      focusItem(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      focusItem(-1);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
    }
  }
</script>

<svelte:window
  oncontextmenu={onContextMenu}
  onpointerdown={onPointerDown}
  onkeydown={onKeydown}
  onresize={() => open && close(false)}
  onblur={() => open && close(false)}
/>

{#if open}
  <div
    bind:this={menuEl}
    class="menu text-context-menu"
    role="menu"
    style={`left: ${pos.left}px; top: ${pos.top}px; min-width: 190px;`}
    onpointerdown={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.preventDefault()}
  >
    {#each items as item (item.id)}
      <button
        class="menu-item"
        class:danger={item.danger}
        role="menuitem"
        disabled={item.disabled}
        onclick={() => runItem(item)}
      >
        <Icon name={item.icon} size={18} /> {item.label}
        {#if item.shortcut}<span class="shortcut">{item.shortcut}</span>{/if}
      </button>
    {/each}
  </div>
{/if}
