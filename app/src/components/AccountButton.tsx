// The account control in the top bar — where people expect to find it: the reader's initials,
// opening the account side-sheet. The app is only shown signed in, so there is always someone;
// until /me has answered the avatar shows a neutral mark. It re-reads the account whenever the
// sheet closes, so a changed name shows at once.

import { useEffect, useState } from "react";
import { type Me } from "../api/remote";
import { useMe, refreshMe } from "../hooks/useMe";
import { SideSheet } from "./SideSheet";
import { AccountSheet } from "./AccountSheet";
import { OPEN_ACCOUNT_EVENT } from "./CorpusAccessBanner";

/** Up to two initials — the conventional avatar fallback, same as the panel's. */
function initials(me: Me): string {
  const src = me.displayName.trim() || me.email;
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function AccountButton() {
  const { me } = useMe();
  const [open, setOpen] = useState(false);

  // other parts of the app (the corpus banner, the Guide) can ask for the sheet
  useEffect(() => {
    const open = () => setOpen(true);
    window.addEventListener(OPEN_ACCOUNT_EVENT, open);
    return () => window.removeEventListener(OPEN_ACCOUNT_EVENT, open);
  }, []);

  const who = me ? me.displayName || me.email : "Your account";
  return (
    <>
      <button
        className="avatar-btn"
        title={me ? `${who} · ${me.roleLabel || me.role}` : who}
        aria-label={`Account: ${who}`}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden>{me ? initials(me) : "·"}</span>
      </button>

      <SideSheet
        open={open}
        title="Research community"
        onClose={() => { setOpen(false); void refreshMe(); }}
      >
        <AccountSheet />
      </SideSheet>
    </>
  );
}
