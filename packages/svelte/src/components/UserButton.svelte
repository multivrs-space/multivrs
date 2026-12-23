<!-- Their picture, with a menu: manage account, sign out. -->
<script>
import Screen from "./Screen.svelte";

let options = $props();
</script>

<Screen {...options} name="user-button" />
