import { MarkdownContent } from '../../components/MarkdownContent';

export function SharedMarkdown({ source, translate }: { source: string; translate?: (key: string) => string }) {
  return <MarkdownContent className="body wp-shared-markdown" source={source} translate={translate} />;
}
