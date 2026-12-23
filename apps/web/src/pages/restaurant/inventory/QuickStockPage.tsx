import { useState, useRef, useMemo, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Package, Barcode, Plus, Minus, UserPlus, CheckCircle, RefreshCw, Search, Truck, ArrowDownCircle, ArrowUpCircle
} from 'lucide-react';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { cn } from '@/lib/utils';

export default function QuickStockPage() {
  const qc = useQueryClient();
  const scanRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [actionType, setActionType] = useState<'stock_in' | 'out'>('stock_in');
  const [qty, setQty] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [note, setNote] = useState('');

  // Inline Instant New Supplier State (just Name + optional Phone!)
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [newSupplierName, setNewSupplierName] = useState('');
  const [newSupplierPhone, setNewSupplierPhone] = useState('');

  // Auto-focus barcode scanner box on load
  useEffect(() => {
    scanRef.current?.focus();
  }, []);

  // Load inventory items
  const { data: items = [], isLoading: loadingItems } = useQuery({
    queryKey: ['quick-stock-items'],
    queryFn: () => api.get('/restaurant/inventory/items').then((r) => r.data?.data || []),
    staleTime: 20000,
  });

  // Load suppliers
  const { data: suppliers = [] } = useQuery({
    queryKey: ['quick-stock-suppliers'],
    queryFn: () => api.get('/restaurant/inventory/suppliers').then((r) => r.data?.data || []),
    staleTime: 20000,
  });

  // Load recent movements
  const { data: movements = [], refetch: refetchMovements } = useQuery({
    queryKey: ['quick-stock-movements'],
    queryFn: () => api.get('/restaurant/inventory/movements').then((r) => (r.data?.data || []).slice(0, 20)),
  });

  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return items.slice(0, 30);
    return items.filter((it: any) =>
      String(it.name || '').toLowerCase().includes(q) ||
      String(it.barcode || '').toLowerCase().includes(q) ||
      String(it.sku || '').toLowerCase().includes(q)
    ).slice(0, 30);
  }, [items, searchTerm]);

  const handleScanOrEnter = (rawValue: string) => {
    const q = rawValue.trim().toLowerCase();
    if (!q) return;
    const exact = items.find((it: any) =>
      String(it.barcode || '').toLowerCase() === q ||
      String(it.sku || '').toLowerCase() === q ||
      String(it.name || '').toLowerCase() === q
    );
    const match = exact || filteredItems[0];
    if (match) {
      setSelectedItem(match);
      setSearchTerm(match.name);
      toast.success(`Selected: ${match.name}`, { icon: '📦', duration: 1200 });
      setTimeout(() => {
        qtyRef.current?.focus();
        qtyRef.current?.select();
      }, 60);
    } else {
      toast.error(`No item found for "${rawValue}"`);
    }
  };

  // Global barcode scanner support (works even if cursor is outside input!)
  useEffect(() => {
    let buffer = '';
    let lastTime = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastTime > 80) buffer = '';
      lastTime = now;
      if (e.key === 'Enter' && buffer.length >= 2) {
        e.preventDefault();
        handleScanOrEnter(buffer);
        buffer = '';
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, filteredItems]);

  // Instant Add Supplier mutation (just Name + optional Phone!)
  const addSupplierMutation = useMutation({
    mutationFn: async () => {
      if (!newSupplierName.trim()) throw new Error('Enter supplier name');
      const res = await api.post('/restaurant/inventory/suppliers', {
        name: newSupplierName.trim(),
        phone: newSupplierPhone.trim() || undefined,
      });
      return res.data?.data;
    },
    onSuccess: (created: any) => {
      toast.success(`Added supplier: ${created.name}!`);
      qc.invalidateQueries({ queryKey: ['quick-stock-suppliers'] });
      qc.invalidateQueries({ queryKey: ['suppliers'] });
      setSelectedSupplierId(String(created.id));
      setNewSupplierName('');
      setNewSupplierPhone('');
      setShowAddSupplier(false);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || err.message || 'Could not add supplier');
    },
  });

  // Stock Adjust mutation
  const adjustStockMutation = useMutation({
    mutationFn: async () => {
      if (!selectedItem) throw new Error('Please scan or choose an item first');
      const n = Number(qty);
      if (!Number.isFinite(n) || n <= 0) throw new Error('Enter a valid quantity greater than 0');
      const supplierObj = suppliers.find((s: any) => String(s.id) === String(selectedSupplierId));
      const fullNote = [
        supplierObj ? `Supplier: ${supplierObj.name}` : '',
        note.trim(),
      ].filter(Boolean).join(' • ') || (actionType === 'stock_in' ? 'Quick Stock Added' : 'Quick Stock Reduced');

      const res = await api.post(`/restaurant/inventory/items/${selectedItem.id}/movements`, {
        type: actionType,
        quantity: n,
        note: fullNote,
      });
      return { res: res.data, qtyNum: n, itemName: selectedItem.name };
    },
    onSuccess: ({ qtyNum, itemName }) => {
      toast.success(
        actionType === 'stock_in'
          ? `Added +${qtyNum} stock to ${itemName}!`
          : `Reduced -${qtyNum} stock from ${itemName}!`
      );
      qc.invalidateQueries({ queryKey: ['quick-stock-items'] });
      qc.invalidateQueries({ queryKey: ['inventory-items'] });
      qc.invalidateQueries({ queryKey: ['inventory-summary'] });
      refetchMovements();
      setQty('');
      setNote('');
      setSelectedItem(null);
      setSearchTerm('');
      setTimeout(() => scanRef.current?.focus(), 80);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || err.message || 'Failed to save stock');
    },
  });

  const quickQtyBtns = [5, 10, 20, 50, 100];

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-5">
      {/* Header */}
      <div className="bg-white dark:bg-bg-secondary rounded-2xl border border-slate-200 dark:border-border p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2.5">
            <Package className="w-6 h-6 text-blue-600" />
            Quick Stock Adjust
          </h1>
          <p className="text-sm text-slate-600 dark:text-text-muted mt-0.5">
            Simple 3-step stock update: <strong>1. Scan Barcode</strong> → <strong>2. Enter Qty</strong> → <strong>3. Select / Add Supplier &amp; Save</strong>
          </p>
        </div>
        <div className="px-3.5 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs font-bold flex items-center gap-2 shrink-0">
          <Barcode className="w-4 h-4" />
          Scanner Ready Anytime
        </div>
      </div>

      {/* Main 2-Column Clean Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        {/* Left: Simple 3-Step Form */}
        <div className="lg:col-span-3 bg-white dark:bg-bg-secondary rounded-2xl border border-slate-200 dark:border-border p-6 shadow-sm space-y-5">
          {/* STEP 1: Scan Barcode or Search */}
          <div className="space-y-2">
            <label className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-black flex items-center justify-center">1</span>
              Scan Barcode or Type Item Name
            </label>
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                ref={scanRef}
                type="text"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  if (selectedItem && e.target.value !== selectedItem.name) {
                    setSelectedItem(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleScanOrEnter(searchTerm);
                  }
                }}
                placeholder="Scan barcode here or search item..."
                className="w-full pl-10 pr-4 py-3 text-base font-bold rounded-xl border-2 border-slate-300 dark:border-border bg-white dark:bg-bg-tertiary text-slate-900 dark:text-white focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              />
            </div>

            {/* Quick matching dropdown */}
            {!selectedItem && searchTerm.trim().length > 0 && (
              <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg divide-y divide-slate-100">
                {loadingItems ? (
                  <div className="p-3 text-xs text-slate-500">Loading items...</div>
                ) : filteredItems.length === 0 ? (
                  <div className="p-3 text-xs text-slate-500">No items found matching "{searchTerm}"</div>
                ) : (
                  filteredItems.map((it: any) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => {
                        setSelectedItem(it);
                        setSearchTerm(it.name);
                        setTimeout(() => qtyRef.current?.focus(), 60);
                      }}
                      className="w-full px-4 py-2.5 text-left hover:bg-blue-50 flex items-center justify-between gap-2 transition"
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-900">{it.name}</div>
                        <div className="text-xs text-slate-500 font-mono">{it.barcode || it.sku || 'No barcode'}</div>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-extrabold">
                        Stock: {Number(it.currentStock || 0)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}

            {/* Selected Item Banner */}
            {selectedItem && (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
                <div>
                  <div className="text-base font-black text-emerald-950">{selectedItem.name}</div>
                  <div className="text-xs font-semibold text-emerald-700">
                    Code: {selectedItem.barcode || selectedItem.sku || '—'} • Unit: {selectedItem.unit?.name || 'Piece'}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">Current Stock</div>
                  <div className="text-2xl font-black text-emerald-900 leading-none">
                    {Number(selectedItem.currentStock || 0)}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* STEP 2: Add or Reduce Stock Qty */}
          <div className="space-y-2.5">
            <label className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-black flex items-center justify-center">2</span>
              Enter Quantity
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setActionType('stock_in')}
                className={cn(
                  'py-3 rounded-xl border-2 font-extrabold text-sm flex items-center justify-center gap-2 transition',
                  actionType === 'stock_in'
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-sm'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                )}
              >
                <ArrowDownCircle className="w-4 h-4" />
                Add Stock (+)
              </button>
              <button
                type="button"
                onClick={() => setActionType('out')}
                className={cn(
                  'py-3 rounded-xl border-2 font-extrabold text-sm flex items-center justify-center gap-2 transition',
                  actionType === 'out'
                    ? 'bg-rose-600 border-rose-600 text-white shadow-sm'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                )}
              >
                <ArrowUpCircle className="w-4 h-4" />
                Reduce Stock (-)
              </button>
            </div>

            <input
              ref={qtyRef}
              type="number"
              min="0.01"
              step="any"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && selectedItem && Number(qty) > 0) {
                  e.preventDefault();
                  adjustStockMutation.mutate();
                }
              }}
              placeholder="Qty (e.g. 50)"
              className="w-full px-4 py-3 text-2xl font-black text-center rounded-xl border-2 border-slate-300 bg-white text-slate-900 focus:outline-none focus:border-blue-600"
            />

            <div className="flex flex-wrap gap-2">
              {quickQtyBtns.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setQty(String(n))}
                  className={cn(
                    'px-4 py-2 rounded-lg text-sm font-bold border transition',
                    Number(qty) === n
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-200'
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* STEP 3: Select Supplier OR Instant + New Supplier (Just Name!) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-black flex items-center justify-center">3</span>
                Supplier (Optional)
              </label>
              <button
                type="button"
                onClick={() => setShowAddSupplier((v) => !v)}
                className="text-xs font-extrabold text-blue-600 hover:text-blue-700 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 transition"
              >
                <UserPlus className="w-3.5 h-3.5" />
                {showAddSupplier ? 'Cancel' : '+ Instant New Supplier'}
              </button>
            </div>

            {showAddSupplier ? (
              <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 space-y-2.5">
                <div className="text-xs font-bold text-blue-900">Quick Add Supplier (Just Name!)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newSupplierName}
                    onChange={(e) => setNewSupplierName(e.target.value)}
                    placeholder="Supplier Name *"
                    className="px-3 py-2.5 rounded-lg border border-blue-300 bg-white text-slate-900 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                    autoFocus
                  />
                  <input
                    type="text"
                    value={newSupplierPhone}
                    onChange={(e) => setNewSupplierPhone(e.target.value)}
                    placeholder="Phone (Optional)"
                    className="px-3 py-2.5 rounded-lg border border-blue-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <button
                  type="button"
                  disabled={addSupplierMutation.isPending || !newSupplierName.trim()}
                  onClick={() => addSupplierMutation.mutate()}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-extrabold uppercase tracking-wide flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {addSupplierMutation.isPending ? 'Adding...' : 'Save & Select Supplier'}
                </button>
              </div>
            ) : (
              <select
                value={selectedSupplierId}
                onChange={(e) => setSelectedSupplierId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-bold focus:outline-none focus:border-blue-600"
              >
                <option value="">-- No Supplier / Own Bakery --</option>
                {suppliers.map((s: any) => (
                  <option key={s.id} value={s.id}>
                    {s.name}{s.phone ? ` (${s.phone})` : ''}
                  </option>
                ))}
              </select>
            )}

            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note / bill no..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 text-slate-900 text-xs focus:outline-none focus:border-blue-500"
            />
          </div>

          {/* Save Button */}
          <button
            type="button"
            disabled={adjustStockMutation.isPending || !selectedItem || !qty}
            onClick={() => adjustStockMutation.mutate()}
            className={cn(
              'w-full py-4 rounded-xl text-white text-base font-black uppercase tracking-wide shadow-lg flex items-center justify-center gap-2 transition active:scale-[0.99] disabled:opacity-50',
              actionType === 'stock_in' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
            )}
          >
            {adjustStockMutation.isPending ? (
              <><RefreshCw className="w-5 h-5 animate-spin" /> Saving...</>
            ) : (
              <><CheckCircle className="w-5 h-5" /> {actionType === 'stock_in' ? 'Add Stock Now' : 'Reduce Stock Now'}</>
            )}
          </button>
        </div>

        {/* Right: Recent Stock Updates */}
        <div className="lg:col-span-2 bg-white dark:bg-bg-secondary rounded-2xl border border-slate-200 dark:border-border p-5 shadow-sm flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Truck className="w-4 h-4 text-blue-600" />
              Recent Stock Updates
            </h2>
            <button
              type="button"
              onClick={() => refetchMovements()}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>

          {movements.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-sm text-slate-500 text-center py-8">
              No stock updates yet today.<br />Scan an item on the left to start!
            </div>
          ) : (
            <div className="space-y-2.5 overflow-y-auto max-h-[520px] pr-1">
              {movements.map((m: any) => {
                const isAdd = ['stock_in', 'purchase', 'adjustment'].includes(m.type);
                return (
                  <div
                    key={m.id}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-sm truncate">
                        {m.item?.name || `Item #${m.itemId}`}
                      </div>
                      <div className="text-xs text-slate-500 truncate">
                        {m.note || m.type}
                      </div>
                    </div>
                    <div className={cn(
                      'text-sm font-black shrink-0 px-2.5 py-1 rounded-lg flex items-center gap-1',
                      isAdd ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                    )}>
                      {isAdd ? <Plus className="w-3 h-3" /> : <Minus className="w-3 h-3" />}
                      {Number(m.quantity || 0)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
