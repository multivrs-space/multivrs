<!-- A plain button that signs out. -->
<script>
import { useMultivrs } from "../context";

let { redirectTo, onclick, children, ...rest } = $props();
const multivrs = useMultivrs();

function press(event) {
  onclick?.(event);
  if (!event.defaultPrevented) void multivrs.signOut({ redirectTo });
}
</script>

<button type="button" {...rest} onclick={press}
  >{#if children}{@render children()}{:else}Sign out{/if}</button
>
