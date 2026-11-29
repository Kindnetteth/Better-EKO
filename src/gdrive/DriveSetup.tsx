import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDrive } from "./useDrive";

/**
 * One-time Google Drive setup: each person uses their own free Google key, so there are no
 * shared limits. Every step opens the exact Google page; the last step picks the file
 * Google downloads. Then EKO connects straight away.
 */
const STEPS: { title: string; body: string; url: string; button: string }[] = [
  {
    title: "Create a project",
    body: "Sign in with your Google account, name the project “EKO”, and click Create.",
    url: "https://console.cloud.google.com/projectcreate",
    button: "Open Google Cloud",
  },
  {
    title: "Turn on Google Drive",
    body: "Make sure your EKO project is selected at the top, then click Enable.",
    url: "https://console.cloud.google.com/apis/library/drive.googleapis.com",
    button: "Open Drive API",
  },
  {
    title: "Set up sign-in",
    body: "Click Get started. App name: EKO, pick your email, choose External, add your email again, agree, and Create.",
    url: "https://console.cloud.google.com/auth/branding",
    button: "Open sign-in setup",
  },
  {
    title: "Keep it signed in",
    body: "Click Publish app and confirm. (Otherwise Google signs you out every 7 days.) It stays private to you.",
    url: "https://console.cloud.google.com/auth/audience",
    button: "Open Audience",
  },
  {
    title: "Create your key",
    body: "Application type: Desktop app, name it EKO, click Create, then click Download JSON.",
    url: "https://console.cloud.google.com/auth/clients/create",
    button: "Open Create client",
  },
];

export function DriveSetup({ compact = false }: { compact?: boolean }) {
  const [done, setDone] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");

  const openStep = (i: number) => {
    void openUrl(STEPS[i].url).catch(() => {});
    setDone((d) => new Set(d).add(i));
  };
  const finish = async () => {
    await useDrive.getState().refresh();
    void useDrive.getState().connect();
  };
  const pickFile = async () => {
    setError(null);
    const path = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: "Google key", extensions: ["json"] }],
    });
    if (!path || Array.isArray(path)) return;
    try {
      await invoke("gdrive_use_key_file", { path });
      await finish();
    } catch (e) {
      setError(String(e));
    }
  };
  const saveManual = async () => {
    setError(null);
    if (!id.trim()) return;
    try {
      await useDrive.getState().setClient(id, secret);
      await finish();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className={`gd-setup${compact ? " compact" : ""}`}>
      {!compact && (
        <p className="gd-setup__intro">
          One-time setup, about 5 minutes, free. You make your own Google key so EKO can sign in to
          your Drive. Nobody else uses it.
        </p>
      )}
      <ol className="gd-steps">
        {STEPS.map((s, i) => (
          <li key={i} className={`gd-step${done.has(i) ? " done" : ""}`}>
            <span className="gd-step__n">{done.has(i) ? "✓" : i + 1}</span>
            <div className="gd-step__text">
              <b>{s.title}</b>
              <span>{s.body}</span>
            </div>
            <button className="btn ghost" onClick={() => openStep(i)}>
              {s.button}
            </button>
          </li>
        ))}
        <li className="gd-step gd-step--last">
          <span className="gd-step__n">{STEPS.length + 1}</span>
          <div className="gd-step__text">
            <b>Give EKO the key</b>
            <span>Pick the file you just downloaded (it starts with “client_secret”).</span>
          </div>
          <button className="btn" onClick={() => void pickFile()}>
            Choose file…
          </button>
        </li>
      </ol>
      {error && <p className="set-note drive-error">{error}</p>}
      {manual ? (
        <div className="set-form gd-manual">
          <input
            className="set-input"
            placeholder="Client ID"
            value={id}
            onChange={(e) => setId(e.target.value)}
            spellCheck={false}
          />
          <input
            className="set-input"
            placeholder="Client secret"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            spellCheck={false}
          />
          <button className="btn" onClick={() => void saveManual()}>
            Save and connect
          </button>
        </div>
      ) : (
        <button className="gd-link" onClick={() => setManual(true)}>
          Or paste the Client ID and secret instead
        </button>
      )}
    </div>
  );
}
