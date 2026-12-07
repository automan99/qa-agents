import { Navigate, Route, Routes } from 'react-router-dom';
import { GuidePage } from '../features/guide';
import { ProductPage, RequirementPage } from '../features/product';
import { RunDetailPage, RunListPage } from '../features/run';
import { RulesPage } from '../features/rules';
import {
  AgentsCatalogPage,
  SkillsCatalogPage,
} from '../features/assets';
import { SettingsPage } from '../features/settings';
import { WaiverApprovalPage } from '../features/waiver/WaiverApprovalPage';
import { WorkbenchPage } from '../features/workbench';
import { EmptyState } from '../ui/EmptyState';

function NotFoundPage() {
  return (
    <EmptyState
      title="页面不存在"
      description="请检查地址，或使用命令面板（⌘K）跳转到其他页面。"
    />
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/workbench" replace />} />
      <Route path="/workbench" element={<WorkbenchPage />} />
      <Route path="/guide" element={<GuidePage />} />
      <Route path="/runs" element={<RunListPage />} />
      <Route path="/runs/:projectId/:runId/*" element={<RunDetailPage />} />
      <Route path="/product" element={<ProductPage />} />
      <Route path="/product/requirement" element={<RequirementPage />} />
      <Route path="/artifacts" element={<Navigate to="/runs" replace />} />
      <Route path="/agents" element={<AgentsCatalogPage />} />
      <Route path="/skills" element={<SkillsCatalogPage />} />
      <Route path="/rules" element={<RulesPage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/waiver/:token" element={<WaiverApprovalPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
