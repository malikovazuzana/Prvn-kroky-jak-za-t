import React, { useState } from "react";
import { Loader2, X } from "lucide-react";
import { loginWithGoogle } from "../firebase";

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

function mapAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || "";
  const host =
    typeof window !== "undefined" ? window.location.hostname : "tato doména";

  switch (code) {
    case "auth/unauthorized-domain":
      return `Doména (${host}) ještě není povolena pro přihlášení přes Google — přidejte ji prosím v nastavení Firebase (Authentication > Settings > Authorized domains).`;
    case "auth/popup-blocked":
      return "Prohlížeč zablokoval přihlašovací okno Google. Povolte prosím vyskakovací okna pro tuto stránku a zkuste to znovu.";
    case "auth/cancelled-popup-request":
      return "Předchozí pokus o přihlášení byl přerušen. Klikněte prosím znovu.";
    case "auth/popup-closed-by-user":
      return "Přihlašovací okno bylo zavřeno před dokončením.";
    case "auth/operation-not-supported-in-this-environment":
      return "Přihlašovací okno není v tomto náhledu podporováno — otevřete prosím aplikaci v nové kartě prohlížeče.";
    case "auth/network-request-failed":
      return "Chyba sítě při přihlašování. Zkontrolujte prosím připojení k internetu.";
    case "auth/too-many-requests":
      return "Příliš mnoho pokusů. Zkuste to prosím za chvilku znovu.";
    default:
      return "Nepodařilo se dokončit přihlášení přes Google. Zkuste to prosím znovu.";
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  onClose,
  onSuccess,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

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
              Přihlášení do aplikace
            </h2>
            <p className="mt-1 text-xs text-[#355A4E] leading-relaxed">
              Po přihlášení přes Google účet budete mít svůj To-do kalendář i
              uložené podklady trvale uchované a dostupné i po návratu.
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

        <div className="mt-5 space-y-3">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 leading-relaxed"
            >
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={handleGoogleSignIn}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-4 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#75C2A4] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-60 transition-colors"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Pokračovat přes Google účet</span>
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
