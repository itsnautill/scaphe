<script lang="ts">
  interface Props {
    /** "MM:SS" or "H:MM:SS". Each digit rolls on change. */
    value: string;
    label?: string;
  }
  let { value, label = '' }: Props = $props();

  let el: HTMLDivElement;
  let slots: HTMLSpanElement[] = [];
  let layoutKey = '';

  const shown = { transform: 'none' };
  const sharp = { filter: 'blur(0px)', opacity: 1 };
  const soft = { filter: 'blur(0.08em)', opacity: 0 };

  const opts = (duration: number, easing: string): KeyframeAnimationOptions => ({
    duration,
    delay: 0,
    easing,
    fill: 'both'
  });

  function roll(slot: HTMLSpanElement, char: string, delay: number) {
    const old = slot.lastElementChild as HTMLElement | null;
    const next = document.createElement('span');
    next.textContent = char;
    slot.append(next);
    if (!old) return; // first draw: no animation

    const out = { ...opts(230, 'ease-in'), delay };
    const inMove = { ...opts(420, 'cubic-bezier(0.3, 1.35, 0.5, 1)'), delay };
    const outFade = { ...opts(200, 'ease-in'), delay };
    const inFade = { ...opts(250, 'ease-out'), delay };

    old.animate([shown, { transform: 'translateY(-0.4em) scale(0.45)' }], out);
    old.animate([sharp, soft], outFade).onfinish = () => old.remove();

    next.animate([{ transform: 'translateY(0.37em) scale(0.35)' }, shown], inMove);
    next.animate([soft, sharp], inFade);
  }

  function setPlain(slot: HTMLSpanElement, char: string) {
    const span = document.createElement('span');
    span.textContent = char;
    slot.replaceChildren(span);
  }

  function build(groups: string[]) {
    el.replaceChildren();
    slots = [];
    const frag = document.createDocumentFragment();
    groups.forEach((group, gi) => {
      if (gi > 0) {
        const colon = document.createElement('span');
        colon.className = 'colon';
        colon.textContent = ':';
        colon.setAttribute('aria-hidden', 'true');
        frag.append(colon);
      }
      for (const ch of group) {
        const slot = document.createElement('span');
        slot.className = 'slot';
        slot.setAttribute('aria-hidden', 'true');
        setPlain(slot, ch);
        frag.append(slot);
        slots.push(slot);
      }
    });
    el.append(frag);
  }

  function draw(time: string) {
    if (!el) return;
    const groups = time.split(':');
    const key = groups.map((g) => g.length).join(':');

    // Layout changed (for example "59:59" to "1:00:00"): rebuild without animation.
    if (key !== layoutKey) {
      layoutKey = key;
      build(groups);
      return;
    }

    const chars = groups.join('');
    const changed: number[] = [];
    for (let i = 0; i < chars.length; i++) {
      if (slots[i]?.lastElementChild?.textContent !== chars[i]) changed.push(i);
    }
    if (!changed.length) return;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const i of changed) setPlain(slots[i], chars[i]);
      return;
    }

    changed.forEach((i, n) =>
      roll(slots[i], chars[i], changed.length > 1 ? (n * 180) / (changed.length - 1) : 0)
    );
  }

  $effect(() => {
    draw(value);
  });
</script>

<div class="flip-clock" bind:this={el} role="timer" aria-label={label} aria-live="off"></div>

<style>
  .flip-clock {
    display: flex;
    justify-content: center;
    line-height: 1;
    font-family: var(--font-mono);
    font-size: clamp(88px, 20vh, 140px);
    font-weight: 600;
    letter-spacing: -0.045em;
    color: var(--text);
    font-variant-numeric: tabular-nums;
    font-feature-settings: 'tnum', 'calt' 0;
    white-space: nowrap;
  }
  .flip-clock :global(.slot) {
    display: grid;
    justify-items: center;
    width: 1ch;
  }
  .flip-clock :global(.slot > span) {
    grid-area: 1 / 1;
    display: block;
    will-change: transform, filter, opacity;
  }
  .flip-clock :global(.colon) {
    position: relative;
    top: -0.07em;
  }
</style>
