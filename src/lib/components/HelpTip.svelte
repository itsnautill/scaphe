<script lang="ts" module>
  let nextTipId = 0;
</script>

<script lang="ts">
  // Small question-mark icon with a themed help tooltip.
  // Shows at once on hover or keyboard focus, fades out on leave.
  // The bubble lives at the end of <body>, so scroll containers cannot clip it.
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { app } from '$lib/state.svelte';
  import { t } from '$lib/i18n';

  let { text, label = '', class: className = '' }: { text: string; label?: string; class?: string } = $props();

  const tipId = `help-tip-${++nextTipId}`;
  const shownLabel = $derived(label || t(app.lang, 'More information'));

  let button: HTMLButtonElement | undefined = $state();
  let bubble: HTMLDivElement | null = null;
  let open = false;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerKind = '';

  function reducedMotion(): boolean {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  function makeBubble() {
    if (bubble) return;
    bubble = document.createElement('div');
    bubble.id = tipId;
    bubble.className = 'ui-tooltip help-tip-bubble';
    bubble.setAttribute('role', 'tooltip');
    bubble.hidden = true;
    document.body.appendChild(bubble);
  }

  function place() {
    if (!bubble || !button || bubble.hidden) return;
    const r = button.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    const pad = 8;
    let left = r.left + r.width / 2 - b.width / 2;
    left = Math.max(pad, Math.min(left, vw - b.width - pad));
    let top = r.top - b.height - gap;
    if (top < pad) {
      top = r.bottom + gap;
      if (top + b.height > vh - pad) top = Math.max(pad, vh - b.height - pad);
    }
    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(top)}px`;
  }

  function show() {
    if (!text.trim() || !button) return;
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    makeBubble();
    if (!bubble) return;
    bubble.textContent = text;
    bubble.hidden = false;
    bubble.classList.remove('is-leaving');
    bubble.style.left = '-9999px';
    bubble.style.top = '0px';
    place();
    if (!open) {
      open = true;
      button.setAttribute('aria-describedby', tipId);
    }
  }

  function hide() {
    if (!bubble || !open) return;
    open = false;
    button?.removeAttribute('aria-describedby');
    bubble.classList.add('is-leaving');
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (open || !bubble) return;
      bubble.hidden = true;
      bubble.classList.remove('is-leaving');
    }, reducedMotion() ? 0 : 140);
  }

  function onPointerEnter(e: PointerEvent) {
    if (e.pointerType === 'touch') return;
    show();
  }

  function onPointerLeave(e: PointerEvent) {
    if (e.pointerType === 'touch') return;
    hide();
  }

  function onPointerDown(e: PointerEvent) {
    pointerKind = e.pointerType;
  }

  function onFocus() {
    if (pointerKind === 'touch') return;
    show();
  }

  function onBlur() {
    pointerKind = '';
    hide();
  }

  function onClick(e: MouseEvent) {
    // Touch taps and keyboard activation toggle; mouse clicks keep hover behavior.
    if (pointerKind === 'touch' || e.detail === 0) {
      if (open) hide();
      else show();
    }
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && button?.contains(target)) return;
    hide();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) hide();
  }

  function onViewportChange() {
    if (open) place();
  }

  onDestroy(() => {
    if (hideTimer !== null) clearTimeout(hideTimer);
    bubble?.remove();
    bubble = null;
  });

  $effect(() => {
    if (bubble && !bubble.hidden) bubble.textContent = text;
  });
</script>

<svelte:window
  onpointerdowncapture={onWindowPointerDown}
  onkeydowncapture={onWindowKeydown}
  onscrollcapture={onViewportChange}
  onresize={onViewportChange}
/>

<button
  bind:this={button}
  type="button"
  class={`help-tip ${className}`.trim()}
  aria-label={shownLabel}
  onpointerenter={onPointerEnter}
  onpointerleave={onPointerLeave}
  onpointerdown={onPointerDown}
  onfocus={onFocus}
  onblur={onBlur}
  onclick={onClick}
>
  <Icon name="circle-question-mark" size={15} strokeWidth={1.9} />
</button>

<style>
  .help-tip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 22px;
    height: 22px;
    padding: 0;
    margin: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--muted);
    opacity: 0.78;
    cursor: help;
    vertical-align: middle;
    touch-action: manipulation;
    transition: color 120ms ease, opacity 120ms ease, background-color 120ms ease;
  }
  .help-tip:hover {
    color: var(--text);
    opacity: 1;
    background: var(--raised);
  }
  .help-tip:focus-visible {
    color: var(--text);
    opacity: 1;
    background: var(--raised);
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  @media (prefers-reduced-motion: reduce) {
    .help-tip {
      transition: none;
    }
  }
</style>
