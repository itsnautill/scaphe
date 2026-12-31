<script lang="ts">
  // One reusable dropdown that replaces every native <select> in the app.
  // Native selects stay in the DOM (hidden and out of the tab order) so all
  // existing bind:value / onchange code keeps working; each one gets a themed
  // trigger and a shared popup list with a tick on the current choice.
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';

  interface Opt {
    value: string;
    label: string;
    disabled: boolean;
  }
  interface Active {
    select: HTMLSelectElement;
    trigger: HTMLButtonElement;
  }

  const CARET =
    '<span class="dropdown-caret" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>';

  let open = $state(false);
  let active = $state<Active | null>(null);
  let options = $state<Opt[]>([]);
  let highlighted = $state(0);
  let pos = $state({ left: 0, top: 0, width: 200 });
  let listEl = $state<HTMLDivElement | null>(null);

  const triggers = new WeakMap<HTMLSelectElement, HTMLButtonElement>();
  const selectObservers = new Map<HTMLSelectElement, MutationObserver>();

  function selectedLabel(select: HTMLSelectElement): string {
    const option = select.options[select.selectedIndex];
    const text = option?.textContent?.trim() ?? '';
    return text || '—';
  }

  function refresh(select: HTMLSelectElement) {
    const trigger = triggers.get(select);
    if (!trigger) return;
    trigger.disabled = select.disabled;
    const valueEl = trigger.querySelector('.dropdown-value');
    if (valueEl) valueEl.textContent = selectedLabel(select);
    trigger.setAttribute('aria-expanded', open && active?.select === select ? 'true' : 'false');
  }

  function enhance(select: HTMLSelectElement) {
    if (triggers.has(select) || select.dataset.dropdownNative === '1') return;
    if (select.multiple || select.size > 1) return;
    select.dataset.dropdownNative = '1';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = `${select.className} dropdown-trigger`.trim();
    trigger.innerHTML = `<span class="dropdown-value"></span>${CARET}`;
    if (select.id) {
      trigger.id = select.id;
      select.removeAttribute('id');
    }
    const ariaLabel = select.getAttribute('aria-label');
    if (ariaLabel) {
      trigger.setAttribute('aria-label', ariaLabel);
      select.removeAttribute('aria-label');
    }
    const title = select.getAttribute('title');
    if (title) {
      trigger.setAttribute('title', title);
      select.removeAttribute('title');
    }
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    select.setAttribute('tabindex', '-1');
    select.setAttribute('aria-hidden', 'true');

    const wrap = document.createElement('span');
    wrap.className = 'dropdown-wrap';
    select.parentNode?.insertBefore(wrap, select);
    wrap.appendChild(select);
    wrap.appendChild(trigger);

    triggers.set(select, trigger);
    refresh(select);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (select.disabled) return;
      if (open && active?.select === select) close(true);
      else void openFor(select, trigger);
    });
    trigger.addEventListener('keydown', (e) => onTriggerKeydown(e, select, trigger));
    trigger.addEventListener('pointerenter', () => refresh(select));
    trigger.addEventListener('focus', () => refresh(select));

    const observer = new MutationObserver(() => refresh(select));
    observer.observe(select, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled', 'class']
    });
    selectObservers.set(select, observer);
  }

  function scan(root: ParentNode) {
    if (root instanceof HTMLSelectElement) enhance(root);
    root.querySelectorAll?.('select').forEach((el) => enhance(el as HTMLSelectElement));
  }

  function optionsOf(select: HTMLSelectElement): Opt[] {
    return Array.from(select.options).map((o) => ({
      value: o.value,
      label: (o.textContent ?? '').trim(),
      disabled: o.disabled
    }));
  }

  async function openFor(select: HTMLSelectElement, trigger: HTMLButtonElement, preferLast = false) {
    if (open) close(false);
    active = { select, trigger };
    options = optionsOf(select);
    const current = options.findIndex((o) => o.value === select.value);
    let start = current >= 0 ? current : preferLast ? options.length - 1 : 0;
    if (preferLast && current < 0) {
      while (start > 0 && options[start]?.disabled) start--;
    } else if (current < 0) {
      while (start < options.length - 1 && options[start]?.disabled) start++;
    }
    highlighted = Math.max(0, start);
    open = true;
    refresh(select);
    await tick();
    place(trigger);
    scrollHighlighted();
  }

  function place(trigger: HTMLButtonElement) {
    if (!listEl) return;
    const r = trigger.getBoundingClientRect();
    const m = listEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let width = Math.max(r.width, 180, Math.min(240, m.width));
    width = Math.min(width, vw - 16);
    let left = Math.max(8, Math.min(r.left, vw - width - 8));
    let top = r.bottom + 4;
    if (top + m.height > vh - 8) {
      const above = r.top - m.height - 4;
      if (above >= 8) top = above;
      else top = Math.max(8, vh - m.height - 8);
    }
    pos = { left, top, width };
  }

  function scrollHighlighted() {
    void tick().then(() => {
      const el = listEl?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`);
      el?.scrollIntoView({ block: 'nearest' });
    });
  }

  function close(restoreFocus: boolean) {
    if (!open) return;
    const current = active;
    open = false;
    active = null;
    if (current) {
      refresh(current.select);
      if (restoreFocus && document.contains(current.trigger)) {
        requestAnimationFrame(() => current.trigger.focus({ preventScroll: true }));
      }
    }
  }

  function moveHighlight(delta: number) {
    if (!options.length) return;
    let i = highlighted;
    for (let step = 0; step < options.length; step++) {
      i = (i + delta + options.length) % options.length;
      if (!options[i].disabled) {
        highlighted = i;
        break;
      }
    }
    scrollHighlighted();
  }

  function setHighlight(index: number) {
    if (index < 0 || index >= options.length) return;
    if (options[index].disabled) return;
    highlighted = index;
    scrollHighlighted();
  }

  function choose(index: number) {
    if (!active) return;
    const option = options[index];
    if (!option || option.disabled) return;
    const { select, trigger } = active;
    if (select.value !== option.value) {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    refresh(select);
    close(true);
    void trigger;
  }

  function onTriggerKeydown(e: KeyboardEvent, select: HTMLSelectElement, trigger: HTMLButtonElement) {
    // While open, the window handler owns arrow keys, Enter, Space and Escape.
    if (open && active?.select === select) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      void openFor(select, trigger, false);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      void openFor(select, trigger, true);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      moveHighlight(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveHighlight(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      setHighlight(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      setHighlight(options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      choose(highlighted);
    } else if (e.key === 'Tab') {
      close(false);
    }
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!open) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.dropdown-menu')) return;
    if (active && target && active.trigger.contains(target)) return;
    close(false);
  }

  function onChange(e: Event) {
    const target = e.target;
    if (target instanceof HTMLSelectElement && triggers.has(target)) refresh(target);
  }

  function onScroll(e: Event) {
    if (!open) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('.dropdown-menu')) return;
    close(false);
  }

  function refreshAll() {
    selectObservers.forEach((_observer, select) => {
      if (document.contains(select)) refresh(select);
    });
  }

  onMount(() => {
    scan(document);
    void tick().then(refreshAll);
    requestAnimationFrame(refreshAll);
    const bodyObserver = new MutationObserver((mutations) => {
      let added = false;
      for (const m of mutations) {
        m.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) {
            scan(node);
            added = true;
          }
        });
      }
      if (added) {
        void tick().then(refreshAll);
        requestAnimationFrame(refreshAll);
      }
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    return () => {
      bodyObserver.disconnect();
      selectObservers.forEach((o) => o.disconnect());
      selectObservers.clear();
    };
  });
</script>

<svelte:window
  onkeydown={onWindowKeydown}
  onpointerdown={onWindowPointerDown}
  onscrollcapture={onScroll}
  onresize={() => open && close(false)}
  onblur={() => open && close(false)}
/>

{#if open && active}
  <div
    bind:this={listEl}
    class="menu dropdown-menu"
    role="listbox"
    tabindex="-1"
    aria-label={active.trigger.getAttribute('aria-label') ?? 'Options'}
    style={`left: ${pos.left}px; top: ${pos.top}px; width: ${pos.width}px; max-height: min(320px, calc(100vh - 16px)); z-index: 115;`}
    onpointerdown={(e) => e.stopPropagation()}
  >
    {#each options as opt, i (i)}
      <button
        type="button"
        class="menu-item dropdown-option"
        class:selected={opt.value === active.select.value}
        class:active={i === highlighted}
        role="option"
        aria-selected={opt.value === active.select.value}
        data-index={i}
        disabled={opt.disabled}
        onpointerenter={(e) => { if (e.pointerType !== 'touch') setHighlight(i); }}
        onclick={() => choose(i)}
      >
        <span class="dropdown-opt-label">{opt.label}</span>
        {#if opt.value === active.select.value}<Icon name="check" size={16} />{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .dropdown-menu {
    position: fixed;
    overflow-y: auto;
    min-width: 180px;
    max-width: 320px;
    z-index: 115;
  }
  .dropdown-option {
    justify-content: space-between;
    gap: 10px;
    min-height: 34px;
    font-size: 13px;
  }
  .dropdown-option.active:not(.selected):not(:disabled) {
    background: var(--raised);
    color: var(--text);
  }
  .dropdown-option.selected {
    background: var(--accent);
    color: var(--accent-foreground);
    font-weight: 600;
  }
  .dropdown-option.selected:hover,
  .dropdown-option.selected.active {
    background: var(--accent-hover);
    color: var(--accent-foreground);
  }
  .dropdown-opt-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
