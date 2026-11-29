import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// The same bundle serves the sidebar and the settings page (options.html sets data-view="settings").
const standalone = document.body.dataset.view === "settings";
createRoot(document.getElementById("root")!).render(<App standalone={standalone} initialView={standalone ? "settings" : "reading"} />);
