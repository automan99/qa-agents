export function App() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-[var(--border)] px-6 py-4">
        <h1 className="text-lg font-semibold">ATD Console</h1>
        <p className="text-sm text-[var(--text-muted)]">验收测试设计控制台</p>
      </header>
      <nav aria-label="主导航" className="px-6 py-4">
        <ul className="flex flex-col gap-2">
          <li>指引</li>
          <li>运行</li>
          <li>资产</li>
          <li>设置</li>
        </ul>
      </nav>
    </div>
  );
}
