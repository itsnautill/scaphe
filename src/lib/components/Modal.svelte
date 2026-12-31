<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  interface Props {
    title: string;
    subtitle?: string;
    size?: 'narrow' | 'normal' | 'wide';
    onclose: () => void;
    children: Snippet;
    footer?: Snippet;
  }
  let { title, subtitle = '', size = 'normal', onclose, children, footer }: Props = $props();
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onclose(); } }} />

<div class="overlay-backdrop" role="presentation" onpointerdown={(e) => { if (e.target === e.currentTarget) onclose(); }}>
  <div class="dialog {size}" role="dialog" aria-modal="true" aria-label={title} onpointerdown={(e) => e.stopPropagation()}>
    <div class="dialog-head">
      <div class="stack tight">
        <h2>{title}</h2>
        {#if subtitle}<p class="hint">{subtitle}</p>{/if}
      </div>
      <button class="btn icon ghost sm" onclick={onclose} aria-label="Close dialog" title="Close (Esc)"><Icon name="x" size={18} /></button>
    </div>
    <div class="dialog-body">{@render children()}</div>
    {#if footer}<div class="dialog-foot">{@render footer()}</div>{/if}
  </div>
</div>
