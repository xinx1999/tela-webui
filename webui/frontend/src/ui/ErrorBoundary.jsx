import React from "react";

/** 视图 / 弹窗级错误边界：chunk 404 或渲染异常时按「重新加载」恢复，避免整页白屏（A1）。 */
export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("[Tela WebUI] 界面渲染异常：", error, info);
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary" role="alert">
          <strong>界面出错了</strong>
          <span>{this.state.error?.message || "加载工作区时发生异常，请重新加载页面。"}</span>
          <button type="button" className="button model-path-button" onClick={this.handleReload}>
            重新加载
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
