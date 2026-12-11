import { useEffect, useState } from "react";
import { HomePage } from "./pages/HomePage";
import { RunPage } from "./pages/RunPage";

function runFromHash(): string | null {
  const m = location.hash.match(/^#\/run\/([^/?]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function App() {
  const [runId, setRunId] = useState(runFromHash);
  useEffect(() => {
    const on = () => setRunId(runFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return runId ? <RunPage key={runId} runId={runId} /> : <HomePage />;
}
