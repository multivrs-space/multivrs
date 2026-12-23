<script>
import { provideMultivrs, useAuth } from "../src";
import { useLive } from "../src/data";

let { room, query } = $props();
provideMultivrs();
const auth = useAuth();
const live = useLive(() => query(room));
</script>

<p>{live.rows?.join() ?? "none"}</p>
<i>{auth.user?.name ?? "nobody"}</i>
