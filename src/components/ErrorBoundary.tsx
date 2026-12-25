import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('NexusAgent UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#171715] p-6 text-center text-[#faf9f5]">
          <h1 className="text-xl font-semibold">NexusAgent hit an unexpected UI error</h1>
          <p className="mt-2 max-w-lg text-sm text-zinc-400">
            {this.state.error.message || 'Unknown rendering error'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400"
          >
            Reload NexusAgent
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
