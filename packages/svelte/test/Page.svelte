<script>
import * as sdk from "../src";

let { options } = $props();
// svelte-ignore state_referenced_locally
sdk.provideMultivrs(options);
</script>

<sdk.SignedOut><sdk.SignInButton class="go" /></sdk.SignedOut>
<sdk.SignedIn>members only</sdk.SignedIn>
<sdk.Protect role="admin">admins{#snippet fallback()}not admin{/snippet}</sdk.Protect>
<sdk.UserButton class="me" showName />
