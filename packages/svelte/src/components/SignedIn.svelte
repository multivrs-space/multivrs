<!-- Shown only to signed-in people, once that's known. -->
<script>
import { useAuth } from "../context";

let { children } = $props();
const auth = useAuth();
</script>

{#if auth.isLoaded && auth.isSignedIn}{@render children?.()}{/if}
