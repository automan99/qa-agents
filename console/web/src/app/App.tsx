import { useMatch } from 'react-router-dom';
import { Layout } from './Layout';
import { AppRoutes } from './routes';

export function App() {
  const waiverLink = useMatch('/waiver/:token');
  if (waiverLink) {
    return <AppRoutes />;
  }
  return (
    <Layout>
      <AppRoutes />
    </Layout>
  );
}
