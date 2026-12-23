<!-- A plain button that opens your sign-in page. Style it like any button. -->
<script>
import { useMultivrs } from "../context";

let { returnTo, onclick, children, ...rest } = $props();
const multivrs = useMultivrs();

function press(event) {
  onclick?.(event);
  if (!event.defaultPrevented) void multivrs.signIn({ returnTo });
}
</script>

<button type="button" {...rest} onclick={press}
  >{#if children}{@render children()}{:else}Sign in{/if}</button
>
