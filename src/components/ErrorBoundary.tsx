import React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || "Došlo k neočekávané chybě v aplikaci.",
    };
  }

  componentDidCatch(error: Error) {
    console.error("Application ErrorBoundary caught:", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F4FAF7] text-[#0E2B22] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 space-y-4">
            <h1 className="text-lg font-semibold text-[#0E2B22]">
              Něco se pokazilo při ukládání nebo načítání dat
            </h1>
            <p className="text-sm text-[#355A4E] leading-relaxed">
              Zkuste prosím stránku obnovit. Pokud jste přihlášeni a chyba
              přetrvává, zkuste se odhlásit a znovu přihlásit.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-[#A4DEC7] border border-[#75C2A4] text-[#0A2B21] text-sm font-medium hover:bg-[#8ED3B8] transition-colors"
            >
              Obnovit aplikaci
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
