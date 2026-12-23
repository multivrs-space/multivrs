<!-- A plain button that opens your sign-up page. -->
<script>
import { useMultivrs } from "../context";

let { returnTo, onclick, children, ...rest } = $props();
const multivrs = useMultivrs();

function press(event) {
  onclick?.(event);
  if (!event.defaultPrevented) void multivrs.signUp({ returnTo });
}
</script>

<button type="button" {...rest} onclick={press}
  >{#if children}{@render children()}{:else}Create an account{/if}</button
>
