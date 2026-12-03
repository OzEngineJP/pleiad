import { GitDiffView, type GitDiffViewProps } from './GitDiffView';
import { GitCommitGraph, type GitCommitGraphProps } from './GitCommitGraph';
import { GitChangeBox, type GitChangeBoxProps } from './GitChangeBox';
import { GitBranch, GitTabs, type GitBranchProps, type GitTabsProps } from './GitPanelHeader';
import { WorktreeList, type WorktreeListProps } from './WorktreeList';
import { GitPullRequests, type GitPullRequestsProps } from './GitPullRequests';
import { mountContent, type CreateRoot } from './mountContent';

export function createGitPanelViews(createRoot: CreateRoot) {
  const mountGitDiffView = (container: HTMLElement, props: GitDiffViewProps) =>
    mountContent(createRoot, container, GitDiffView, props, true);
  const mountGitCommitGraph = (container: HTMLElement, props: GitCommitGraphProps) =>
    mountContent(createRoot, container, GitCommitGraph, props, true);
  const mountGitChangeBox = (container: HTMLElement, props: GitChangeBoxProps) =>
    mountContent(createRoot, container, GitChangeBox, props, true);
  const mountGitBranch = (container: HTMLElement, props: GitBranchProps) =>
    mountContent(createRoot, container, GitBranch, props, true);
  const mountGitTabs = (container: HTMLElement, props: GitTabsProps) =>
    mountContent(createRoot, container, GitTabs, props, true);
  const mountGitPullRequests = (container: HTMLElement, props: GitPullRequestsProps) =>
    mountContent(createRoot, container, GitPullRequests, props, true);

  const mountWorktreeList = (container: HTMLElement, props: WorktreeListProps) =>
    mountContent(createRoot, container, WorktreeList, props);

  return {
    mountGitBranch, mountGitTabs, mountGitPullRequests, mountGitCommitGraph, mountGitChangeBox, mountGitDiffView, mountWorktreeList,
  };
}
