import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Category, Collection, CollectionCounts, Prompt, SelectedCollectionView } from './types';
import { fetchCollections } from './api/collections';
import { fetchCategories, fetchPrompts, fetchTags } from './api/prompts';
import { getApiUrl } from './api/config';
import { EchoHeader } from './components/layout/EchoHeader';
import { EchoFooter } from './components/layout/EchoFooter';
import { LandingPage } from './components/landing/LandingPage';
import { SidebarNavigation } from './components/collections/SidebarNavigation';
import { FilterBar } from './components/prompts/FilterBar';
import { PromptGrid } from './components/prompts/PromptGrid';

const WorkbenchPage = lazy(() => import('./components/workbench/WorkbenchPage'));
const PromptDetailModal = lazy(() =>
  import('./components/prompts/PromptDetailModal').then((m) => ({ default: m.PromptDetailModal }))
);
const PromptFormModal = lazy(() =>
  import('./components/prompts/PromptFormModal').then((m) => ({ default: m.PromptFormModal }))
);
const DeletePromptDialog = lazy(() =>
  import('./components/prompts/DeletePromptDialog').then((m) => ({ default: m.DeletePromptDialog }))
);

interface HealthStatus { status: string; database: string; timestamp: string; }
type View = 'overview' | 'library' | 'workbench';

function viewFromPath(): View {
  if (typeof window === 'undefined') return 'overview';
  if (window.location.pathname.startsWith('/workbench')) return 'workbench';
  if (window.location.pathname.startsWith('/library') || window.location.pathname.startsWith('/app')) return 'library';
  return 'overview';
}

export function App() {
  const [view, setView] = useState<View>(viewFromPath);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [counts, setCounts] = useState<CollectionCounts>({ all: 0, uncollected: 0 });
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [metadataLoading, setMetadataLoading] = useState(false);
  const [promptsLoading, setPromptsLoading] = useState(false);
  const [selectedView, setSelectedView] = useState<SelectedCollectionView>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Prompt | null>(null);
  const [detail, setDetail] = useState<Prompt | null>(null);
  const [deleting, setDeleting] = useState<Prompt | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const initializedRef = useRef(false);

  const navigate = useCallback((next: View) => {
    const path = next === 'overview' ? '/' : `/${next}`;
    setView(next);
    window.history.pushState(null, '', path);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    const pop = () => setView(viewFromPath());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  useEffect(() => {
    if (!search.trim()) {
      setDebouncedSearch('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadDynamicMetadata = useCallback(async () => {
    try {
      const [collectionData, tagData] = await Promise.all([
        fetchCollections().catch(() => ({ collections: [], counts: { all: 0, uncollected: 0 } })),
        fetchTags().catch(() => []),
      ]);
      setCollections(collectionData.collections);
      setCounts(collectionData.counts);
      setTags(tagData);
    } finally {
      setMetadataLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'overview' || initializedRef.current) return;
    initializedRef.current = true;
    setMetadataLoading(true);
    Promise.all([
      fetch(getApiUrl('/api/health')).then((response) => response.json()).catch(() => null),
      fetchCategories().catch(() => []),
      loadDynamicMetadata(),
    ]).then(([healthData, categoryData]) => {
      setHealth(healthData);
      setCategories(categoryData);
    });
  }, [view, loadDynamicMetadata]);

  useEffect(() => {
    if (view === 'overview') return;
    const controller = new AbortController();
    setPromptsLoading(true);

    const params: Parameters<typeof fetchPrompts>[0] = {};
    if (selectedView === 'uncollected') params.collection_id = 'uncollected';
    else if (typeof selectedView === 'number') params.collection_id = selectedView;
    if (category) params.category_id = category;
    if (tag) params.tag = tag;
    if (debouncedSearch) params.search = debouncedSearch;

    fetchPrompts(params, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPrompts(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') setPrompts([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPromptsLoading(false);
      });

    return () => controller.abort();
  }, [view, selectedView, category, tag, debouncedSearch, reloadTick]);

  const refresh = useCallback(() => {
    loadDynamicMetadata();
    setReloadTick((tick) => tick + 1);
    setEditing(null);
  }, [loadDynamicMetadata]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setFormOpen(true);
  }, []);

  const openEdit = useCallback((prompt: Prompt) => {
    setDetail(null);
    setEditing(prompt);
    setFormOpen(true);
  }, []);

  const handleFormOpenChange = useCallback((open: boolean) => {
    setFormOpen(open);
    if (!open) setEditing(null);
  }, []);

  const handleClearFilters = useCallback(() => {
    setSearch('');
    setCategory('');
    setTag('');
  }, []);

  const handleCollectionsChanged = useCallback(() => {
    loadDynamicMetadata();
    setReloadTick((tick) => tick + 1);
  }, [loadDynamicMetadata]);

  const handleDetailClose = useCallback(() => setDetail(null), []);
  const handleDetailDelete = useCallback((prompt: Prompt) => {
    setDetail(null);
    setDeleting(prompt);
  }, []);
  const handleDetailTagClick = useCallback((value: string) => {
    setTag(value);
    setDetail(null);
  }, []);
  const handleDeleteDialogChange = useCallback((open: boolean) => {
    if (!open) setDeleting(null);
  }, []);
  const handleDeleted = useCallback(() => {
    setDeleting(null);
    refresh();
  }, [refresh]);

  const openLibrary = useCallback(() => navigate('library'), [navigate]);
  const openWorkbench = useCallback(() => navigate('workbench'), [navigate]);
  const openOverview = useCallback(() => navigate('overview'), [navigate]);

  const activeLabel = selectedView === 'all' ? 'All prompts' : selectedView === 'uncollected' ? 'Uncollected' : collections.find((item) => item.id === selectedView)?.name || 'Collection';

  if (view === 'overview') return <LandingPage onOpenApp={openLibrary} onOpenWorkbench={openWorkbench} />;
  if (view === 'workbench') return (
    <Suspense fallback={<div className="echo-page"><main><p>Loading workbench...</p></main></div>}>
      <WorkbenchPage prompts={prompts} categories={categories} collections={collections} health={health} loading={metadataLoading || promptsLoading} onOpenCreatePrompt={openCreate} onOpenEditPrompt={openEdit} onOpenLibrary={openLibrary} onOpenLanding={openOverview} />
      {formOpen && <PromptFormModal prompt={editing} collections={collections} categories={categories} open={formOpen} onOpenChange={handleFormOpenChange} onSaved={refresh} onCollectionCreated={loadDynamicMetadata} />}
    </Suspense>
  );

  return (
    <div className="echo-page echo-library-page">
      <EchoHeader active="library" onNavigate={navigate} />
      <main>
        <section className="echo-page-title">
          <div><h1>Prompt Library</h1><p>{counts.all} prompts in all collections</p></div>
          <button type="button" className="echo-button echo-button-primary" onClick={openCreate}>New prompt</button>
        </section>
        {health && health.status !== 'ok' && <div className="echo-offline-notice" role="status">Offline. Saved content remains visible when available.</div>}
        <div className="echo-library-layout">
          <SidebarNavigation collections={collections} counts={counts} selectedView={selectedView} onSelectView={setSelectedView} onCollectionsChanged={handleCollectionsChanged} />
          <section className="echo-library-content">
            <FilterBar search={search} onSearchChange={setSearch} selectedCategory={category} onCategoryChange={setCategory} selectedTag={tag} onTagChange={setTag} categories={categories} availableTags={tags} />
            <div className="echo-result-heading"><h2>{activeLabel}</h2><span>{prompts.length} results</span></div>
            <PromptGrid prompts={prompts} loading={promptsLoading} hasActiveFilters={Boolean(search || category || tag)} onClearFilters={handleClearFilters} onCreatePrompt={openCreate} onTagClick={setTag} onOpenDetails={setDetail} />
          </section>
        </div>
      </main>
      <EchoFooter onNavigate={navigate} status={health?.status === 'ok' ? 'online' : 'offline'} />

      <Suspense fallback={null}>
        {detail && <PromptDetailModal prompt={detail} isOpen={Boolean(detail)} onClose={handleDetailClose} onEdit={openEdit} onDelete={handleDetailDelete} onTagClick={handleDetailTagClick} />}
        {formOpen && <PromptFormModal prompt={editing} collections={collections} categories={categories} defaultCollectionId={typeof selectedView === 'number' ? selectedView : null} open={formOpen} onOpenChange={handleFormOpenChange} onSaved={refresh} onCollectionCreated={loadDynamicMetadata} />}
        {deleting && <DeletePromptDialog prompt={deleting} open={Boolean(deleting)} onOpenChange={handleDeleteDialogChange} onDeleted={handleDeleted} />}
      </Suspense>
    </div>
  );
}

export default App;
