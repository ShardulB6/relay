import { Component, type ReactNode } from "react";

import { errorMessage } from "../core/errors.ts";

interface ErrorBoundaryProps {
  /** What to show in place of the children, given the error's message. */
  fallback: (error: string) => ReactNode;
  onError?: (error: unknown) => void;
  children: ReactNode;
}

/** Keeps children that throw while rendering from taking the side panel down with them. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, { error?: string }> {
  state: { error?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: errorMessage(error) };
  }

  componentDidCatch(error: unknown) {
    this.props.onError?.(error);
  }

  render() {
    if (this.state.error === undefined) return this.props.children;
    return this.props.fallback(this.state.error);
  }
}
