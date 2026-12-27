import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// No StrictMode: it loads every report twice in development, and each load is written to the audit record.
createRoot(document.getElementById("root")!).render(<App />);
