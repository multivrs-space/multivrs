<!-- Shown only to signed-in people who pass, with `fallback` for the rest. It hides things; your server still has to check. -->
<script>
import { useAuth, useMultivrs } from "../context";

let { role, permission, team, condition, guests = true, children, fallback } = $props();
const multivrs = useMultivrs();
const auth = useAuth();
const allowed = $derived(
  auth.isSignedIn &&
    (guests || !auth.isGuest) &&
    ((!role && !permission && !team) || auth.has({ permission, role, team })) &&
    (condition?.(multivrs.session) ?? true),
);
</script>

{#if auth.isLoaded}
  {#if allowed}{@render children?.()}{:else}{@render fallback?.()}{/if}
{/if}
