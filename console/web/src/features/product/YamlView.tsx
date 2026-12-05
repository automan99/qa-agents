import { CodeBlock } from './CodeBlock';

export function YamlView({ source }: { source: string }) {
  return <CodeBlock code={source} language="yaml" />;
}
