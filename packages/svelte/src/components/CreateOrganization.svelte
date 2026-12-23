<!-- A form to make an organization. -->
<script>
import Screen from "./Screen.svelte";

let options = $props();
</script>

<Screen {...options} name="create-organization" />
