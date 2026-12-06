import { Component, type ReactNode } from 'react';

/** Renders nothing, for good, if anything inside it throws. For optional extras such as the questionnaire, which must never take a page down with them. */
export default class FailClosed extends Component<{ children: ReactNode; onFail?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFail?.(); }
  render() { return this.state.failed ? null : this.props.children; }
}
