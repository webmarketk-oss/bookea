"use client";

import { Component, type ReactNode } from "react";

type Props = { children: ReactNode; resetKey?: string };
type State = { failed: boolean };

export class SeyaInboxBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(prevProps: Props) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <section className="flex h-full min-h-0 items-center justify-center rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="max-w-md text-center">
            <p className="text-sm font-semibold text-slate-900">
              Cette conversation n’a pas pu s’afficher.
            </p>
            <p className="mt-2 text-sm font-medium text-slate-500">
              La liste des conversations reste disponible. Choisissez un autre
              fil, ou réessayez seulement celui-ci.
            </p>
            <button
              type="button"
              className="mt-4 rounded-2xl bg-slate-950 px-4 py-2 text-sm font-semibold text-white"
              onClick={() => this.setState({ failed: false })}
            >
              Réessayer
            </button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}
