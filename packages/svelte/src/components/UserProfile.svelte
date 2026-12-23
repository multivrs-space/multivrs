<!-- Their account: profile, password, passkeys, sessions. -->
<script>
import Screen from "./Screen.svelte";

let options = $props();
</script>

<Screen {...options} name="user-profile" />
