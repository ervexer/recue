import React, {useEffect, useState} from "react";
import {asset} from "./media.js";
import {getBrowserId, readLocal, resetGuestStorage} from "./collection-storage.js";
import "./auth.css";

async function authRequest(action, method = "GET", payload) {
  const headers = {Authorization: "Bearer " + getBrowserId()};
  if (payload) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/auth/" + action, {
    method, headers, body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(25000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Check the information you entered.");
  return data.account;
}

export function useAccount() {
  const [account, setAccount] = useState(undefined);
  useEffect(() => {
    let active = true;
    authRequest("session")
      .then(value => { if (active) setAccount(current => current === undefined ? value : current); })
      .catch(() => { if (active) setAccount(current => current ?? null); });
    return () => { active = false; };
  }, []);

  async function submitAccount(mode, fields) {
    const registering = mode === "register";
    const snapshot = registering ? readLocal() : null;
    const collections = snapshot && (snapshot.groups.length > 1 || snapshot.words.length) ? snapshot : undefined;
    const value = await authRequest(mode, "POST", registering ? {...fields, collections} : fields);
    if (registering) resetGuestStorage();
    setAccount(value);
    location.hash = "#home";
  }

  async function signOut() {
    await authRequest("logout", "POST");
    setAccount(null);
  }

  async function updateAccount(changes) {
    setAccount(await authRequest("profile", "PATCH", changes));
  }

  return {account, submitAccount, signOut, updateAccount};
}

export function AuthPage({mode, onSubmit}) {
  const registering = mode === "register";
  const title = registering ? "Create an account" : "Sign in";
  const [visible, showPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await onSubmit(mode, fields);
    } catch (error) {
      setError(error instanceof SyntaxError ? "The account service is unavailable. Try again." : error.message);
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-main" aria-labelledby="account-title">
      <div className="auth-artwork"><img className="auth-art" src={asset("hero.png")} alt="Did you catch that? RE:CUE / English through film"/></div>
      <section className="auth-panel">
        <h1 id="account-title">{title}</h1>
        <form className="auth-form" onSubmit={submit}>
          {registering && <label>Username
            <input name="name" placeholder="your name" autoComplete="username" maxLength={120} required/>
          </label>}
          <label>{registering ? "Email" : "Email or username"}
            <input type={registering ? "email" : "text"} name={registering ? "email" : "identifier"}
              placeholder={registering ? undefined : "email or username"} autoComplete={registering ? "email" : "username"}
              maxLength={254} required/>
          </label>
          <label>Password
            <span className="auth-password">
              <input type={visible ? "text" : "password"} name="password"
                placeholder={registering ? undefined : "your password"}
                autoComplete={registering ? "new-password" : "current-password"}
                minLength={registering ? 8 : undefined} maxLength={128} required/>
              <button className="auth-password-toggle" type="button" aria-label={visible ? "Hide password" : "Show password"}
                onClick={() => showPassword(!visible)}><span className={visible ? "auth-eye" : "auth-eye is-hidden"} aria-hidden="true"/></button>
            </span>
          </label>
          {error && <p role="alert" className="auth-error">{error}</p>}
          <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Please wait…" : registering ? "Create account" : "Sign in"}</button>
        </form>
        <p className="auth-switch">{registering ? "Already have an account?" : "Need an account?"}{" "}
          <a href={registering ? "#/login" : "#/register"}>{registering ? "Sign in" : "Create account"}</a></p>
      </section>
    </main>;
}

export function SignOut({onSignOut}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function signOut() {
    setBusy(true);
    setError("");
    try {
      await onSignOut();
    } catch {
      setError("Could not sign out. Try again.");
      setBusy(false);
    }
  }
  return <><button type="button" className="profile-sign-out" onClick={signOut} disabled={busy}>Sign out</button>
    {error && <p role="alert">{error}</p>}</>;
}
