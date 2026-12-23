<!-- The sign-in form itself, on a page of yours. -->
<script>
import Screen from "./Screen.svelte";

let options = $props();
</script>

<Screen {...options} name="sign-in" />
