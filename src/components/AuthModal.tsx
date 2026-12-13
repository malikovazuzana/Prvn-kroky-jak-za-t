import React, { useState } from "react";
import { Loader2, Lock, User, X } from "lucide-react";
import {
  loginWithGoogle,
  loginWithUsername,
  registerWithUsername,
} from "../firebase";

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

function mapAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || "";
  switch (code) {
    case "auth/operation-not-allowed":
      return "Přihlášení jménem a heslem vyžaduje zapnutí poskytovatele Email/Password ve Firebase Console (Authentication → Sign-in method). Mezitím můžete využít tlačítko Přihlásit přes Google nebo pokračovat bez přihlášení.";
    case "auth/email-already-in-use":
      return "Toto uživatelské jméno už existuje. Zkuste se přihlásit nebo zvolte jiné jméno.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Neplatné uživatelské jméno nebo heslo.";
    case "auth/weak-password":
      return "Heslo musí mít alespoň 6 znaků.";
    case "auth/invalid-email":
      return "Uživatelské jméno obsahuje nepovolené znaky. Použijte alespoň 2 písmena nebo číslice.";
    case "auth/popup-closed-by-user":
      return "Přihlašovací okno bylo zavřeno před dokončením.";
    case "auth/too-many-requests":
      return "Příliš mnoho pokusů. Zkuste to prosím za chvilku znovu.";
    default:
      return "Nepodařilo se přihlásit. Zkuste to prosím znovu.";
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  onClose,
  onSuccess,
}) => {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = username.trim();
    const normalizedCheck = trimmedName
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]/g, "");

    if (normalizedCheck.length < 2) {
      setError("Zadejte uživatelské jméno (alespoň 2 znaky).");
      return;
    }
    if (password.length < 6) {
      setError("Heslo musí mít alespoň 6 znaků.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      if (mode === "register") {
        await registerWithUsername(trimmedName, password);
      } else {
        await loginWithUsername(trimmedName, password);
      }
      setUsername("");
      setPassword("");
      onSuccess();
      onClose();
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await loginWithGoogle();
      onSuccess();
      onClose();
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B261E]/35 backdrop-blur-[2px] p-4"
    >
      <div className="w-full max-w-md bg-[#E7F4EE] border border-[#BBDAD0] rounded-xl p-6 sm:p-7 shadow-lg">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#CBE3D8]">
          <div>
            <h2
              id="auth-modal-title"
              className="text-lg font-semibold text-[#0E2B22]"
            >
              {mode === "login"
                ? "Přihlášení do aplikace"
                : "Vytvoření účtu"}
            </h2>
            <p className="mt-1 text-xs text-[#355A4E] leading-relaxed">
              Po přihlášení budete mít svůj To-do kalendář i uložené podklady
              trvale uchované a dostupné i po návratu.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zavřít okno přihlášení"
            className="flex items-center justify-center min-w-[36px] min-h-[36px] rounded-lg bg-[#D5ECE2] text-[#113B2F] hover:bg-[#C3E4D6] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-1.5 p-1 bg-[#D5ECE2] rounded-lg">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`min-h-[38px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === "login"
                ? "bg-[#A4DEC7] text-[#0A2B21] shadow-2xs"
                : "text-[#174838] hover:bg-[#C6E5D7]"
            }`}
          >
            Přihlásit se
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
            }}
            className={`min-h-[38px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === "register"
                ? "bg-[#A4DEC7] text-[#0A2B21] shadow-2xs"
                : "text-[#174838] hover:bg-[#C6E5D7]"
            }`}
          >
            Registrovat se
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="auth-username"
              className="block text-xs font-medium text-[#184134] mb-1.5"
            >
              Uživatelské jméno
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-[#4B7466] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="např. jana_novakova"
                className="w-full min-h-[42px] rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] pl-9 pr-3.5 py-2 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="block text-xs font-medium text-[#184134] mb-1.5"
            >
              Heslo (min. 6 znaků)
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-[#4B7466] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-password"
                type="password"
                autoComplete={
                  mode === "register" ? "new-password" : "current-password"
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[42px] rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] pl-9 pr-3.5 py-2 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25"
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 leading-relaxed"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#75C2A4] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-60 transition-colors"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {mode === "login"
                ? "Přihlásit se jménem a heslem"
                : "Vytvořit účet a uložit data"}
            </span>
          </button>
        </form>

        <div className="my-4 flex items-center gap-3">
          <div className="h-px flex-1 bg-[#CBE3D8]" />
          <span className="text-xs text-[#4B7466]">nebo</span>
          <div className="h-px flex-1 bg-[#CBE3D8]" />
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            disabled={loading}
            onClick={handleGoogleSignIn}
            className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-[#D5ECE2] border border-[#B0D6C6] text-[#0F382C] text-sm font-medium hover:bg-[#C3E4D6] transition-colors"
          >
            Pokračovat přes Google účet
          </button>

          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-[#DDEFE7] border border-[#C2DFD3] text-[#285043] text-xs font-medium hover:bg-[#CCE5DA] transition-colors"
          >
            Pokračovat bez přihlášení (uloží se jen v prohlížeči)
          </button>
        </div>
      </div>
    </div>
  );
};
