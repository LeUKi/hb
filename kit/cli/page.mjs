// npm run page: the simulator for page/ (or a folder given, like examples/number-bomb); --form, --cooldown, --param, --port, --live.

import { main } from "./lib/main.mjs";
import { pageCommand } from "./lib/page.mjs";

await main(pageCommand);
