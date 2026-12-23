<!-- One of the ready-made screens, in an element of its own. -->
<script>
import { untrack } from "svelte";
import { useMultivrs } from "../context";

let { name, class: className, style, ...options } = $props();
const multivrs = useMultivrs();
let at;

$effect(() => {
  const shown = multivrs.show(
    name,
    at,
    untrack(() => ({ ...options })),
  );
  // Runs again with new options, without starting the screen over.
  $effect(() => shown.update({ ...options }));
  return () => shown.remove();
});
</script>

<div bind:this={at} class={className} {style}></div>
