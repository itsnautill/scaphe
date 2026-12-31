<script lang="ts">
  // Replaces every native title= tooltip with an in-app tooltip that matches
  // Scaphe's theme. Works by delegation: on hover or keyboard focus, the
  // title text is moved into this layer and the browser tooltip is stopped.
  import { onMount, tick } from 'svelte';

  const HOVER_DELAY = 380;
  const FOCUS_DELAY = 60;

  let visible = $state(false);
  let leaving = $state(false);
  let text = $state('');
  let pos = $state({ left: 0, top: 0 });
  let tipEl = $state<HTMLDivElement | null>(null);

  let owner: HTMLElement | null = null;
  let savedTitles = new WeakMap<HTMLElement, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function restoreTitle(el: HTMLElement | null) {
    if (!el) return;
    const original = savedTitles.get(el);
    if (original !== undefined) {
      if (!el.hasAttribute('title')) el.setAttribute('title', original);
      savedTitles.delete(el);
    }
  }

  function targetWithTitle(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    if (target.closest('.app-tooltip')) return null;
    const el = target.closest('[title]') as HTMLElement | null;
    if (!el) return null;
    if (savedTitles.has(el)) return el;
    const value = el.getAttribute('title');
    if (!value || !value.trim()) return null;
    return el;
  }

  function isVisibleElement(el: HTMLElement): boolean {
    if (!el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function hide(restore = true) {
    clearTimer();
    if (owner) {
      if (restore) restoreTitle(owner);
      owner = null;
    }
    if (!visible) return;
    visible = false;
    leaving = true;
    if (leaveTimer !== null) clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      leaving = false;
      if (!visible) text = '';
    }, 140);
  }

  async function show(el: HTMLElement) {
    if (!isVisibleElement(el)) {
      hide(false);
      return;
    }
    const value = savedTitles.get(el) ?? el.getAttribute('title') ?? '';
    if (!value.trim()) return;
    if (owner && owner !== el) restoreTitle(owner);
    if (!savedTitles.has(el)) {
      savedTitles.set(el, value);
      el.removeAttribute('title');
    }
    if (leaveTimer !== null) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    leaving = false;
    owner = el;
    text = value.trim();
    pos = { left: -9999, top: -9999 };
    visible = true;
    await tick();
    place(el);
  }

  function place(el: HTMLElement) {
    if (!tipEl || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    const t = tipEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = r.left + r.width / 2 - t.width / 2;
    left = Math.max(8, Math.min(left, vw - t.width - 8));
    let top = r.top - t.height - 8;
    if (top < 8) top = r.bottom + 8;
    if (top + t.height > vh - 8) top = Math.max(8, vh - t.height - 8);
    pos = { left, top };
  }

  function schedule(el: HTMLElement, delay: number) {
    clearTimer();
    if (owner && owner !== el) restoreTitle(owner);
    owner = el;
    const value = savedTitles.get(el) ?? el.getAttribute('title') ?? '';
    if (!value.trim()) return;
    if (!savedTitles.has(el)) {
      savedTitles.set(el, value);
      el.removeAttribute('title');
    }
    timer = setTimeout(() => {
      timer = null;
      if (owner === el) void show(el);
    }, delay);
  }

  function onPointerOver(e: PointerEvent) {
    if (e.pointerType === 'touch') return;
    const el = targetWithTitle(e.target);
    if (!el) return;
    if (owner === el && (visible || timer !== null)) return;
    schedule(el, HOVER_DELAY);
  }

  function onPointerOut(e: PointerEvent) {
    if (!owner) return;
    const to = e.relatedTarget as Node | null;
    if (to && owner.contains(to)) return;
    const from = e.target as Node | null;
    if (from && owner.contains(from)) hide(true);
  }

  function onFocusIn(e: FocusEvent) {
    const el = targetWithTitle(e.target);
    if (!el) return;
    // Keyboard focus shows sooner than hover; mouse focus is handled by hover.
    schedule(el, FOCUS_DELAY);
  }

  function onFocusOut(e: FocusEvent) {
    if (!owner) return;
    const to = e.relatedTarget as Node | null;
    if (to && owner.contains(to)) return;
    hide(true);
  }

  function onPointerDown() {
    if (owner) hide(true);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && owner) hide(true);
  }

  function onScroll(e: Event) {
    if (!owner) return;
    const target = e.target as Node | null;
    if (target && owner.contains(target)) return;
    hide(true);
  }

  let observer: MutationObserver | null = null;

  onMount(() => {
    // If a hovered or focused element changes its title while we hold it,
    // restore it after a short moment so it is not lost.
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && owner && !owner.isConnected) hide(true);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      if (leaveTimer !== null) clearTimeout(leaveTimer);
      hide(false);
    };
  });
</script>

<svelte:window
  onpointerovercapture={onPointerOver}
  onpointeroutcapture={onPointerOut}
  onfocusincapture={onFocusIn}
  onfocusoutcapture={onFocusOut}
  onpointerdowncapture={onPointerDown}
  onkeydowncapture={onKeydown}
  onscrollcapture={onScroll}
  onresize={() => hide(true)}
  onblur={() => hide(true)}
/>

{#if visible || leaving}
  <div
    bind:this={tipEl}
    class="app-tooltip ui-tooltip"
    class:is-leaving={!visible}
    role="tooltip"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    {text}
  </div>
{/if}
