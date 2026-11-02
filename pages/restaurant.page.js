import { initThemeToggle } from "../src/utils/theme.js";
import { startPublicPage } from "../src/features/publicOrdering/publicPage.js";
initThemeToggle({ floating: true });
startPublicPage(document.getElementById("app"));
