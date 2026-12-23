import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { 
  Save, Receipt, MessageSquare, Eye, EyeOff, 
  Maximize2, Settings, Info, UploadCloud, Printer, RefreshCw
} from 'lucide-react';
import { cn, resolveImageUrl } from '@/lib/utils';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { 
  getAvailablePrinters, 
  PrinterInfo, 
  getPrinterSettings, 
  savePrinterSettings, 
  printKOTTicket, 
  printHtmlOrFallback 
} from '@/lib/electronPrint';

export default function BillSettings() {
  const [formData, setFormData] = useState<any>({});
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);

  const fetchPrinters = async () => {
    setLoadingPrinters(true);
    try {
      const list = await getAvailablePrinters();
      setPrinters(list);
    } catch (e) {
      console.warn('Failed to load printers:', e);
    } finally {
      setLoadingPrinters(false);
    }
  };

  useEffect(() => {
    fetchPrinters();
  }, []);

  const handleLogoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      toast.error('File size exceeds maximum 2MB limit. Please select a smaller logo.');
      return;
    }

    setIsUploadingLogo(true);
    const toastId = toast.loading('Uploading logo image...');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.post('/restaurant/upload', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const logoUrl = res.data.url;
      setFormData((prev: any) => ({ ...prev, logoUrl }));
      await api.put('/restaurant/settings/general', { restaurantLogo: logoUrl }).catch(() => {});
      queryClient.invalidateQueries({ queryKey: ['restaurant-settings'] });
      queryClient.invalidateQueries({ queryKey: ['bill-settings'] });
      toast.success('Logo uploaded and synced to General Settings & Bill Display!', { id: toastId });
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Failed to upload logo image', { id: toastId });
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const { data: billSettings, isLoading, refetch } = useQuery({
    queryKey: ['bill-settings'],
    queryFn: () => api.get('/restaurant/bill-settings').then((r) => r.data.data),
  });

  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await api.put('/restaurant/bill-settings', data);
      await api.put('/restaurant/settings/general', {
        restaurantAddress: data.restaurantAddress,
        restaurantPhone: data.restaurantPhone,
        restaurantLogo: data.logoUrl,
      }).catch(() => {});
      return res;
    },
    onSuccess: () => {
      toast.success('Bill settings saved and synced with General Settings!');
      queryClient.invalidateQueries({ queryKey: ['bill-settings'] });
      queryClient.invalidateQueries({ queryKey: ['restaurant-settings'] });
      refetch();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.error || 'Failed to save bill settings');
    }
  });

  useEffect(() => {
    if (!billSettings) return;
    setFormData((prev: any) => ({
      ...prev,
      showGST: prev.showGST ?? billSettings.showGST ?? false,
      showUnitForKOT: prev.showUnitForKOT ?? billSettings.showUnitForKOT ?? false,
      showUnitForNonKOT: prev.showUnitForNonKOT ?? billSettings.showUnitForNonKOT ?? true,
      loyaltyDiscountFormat: prev.loyaltyDiscountFormat ?? billSettings.loyaltyDiscountFormat ?? 'small_line',
      billHeaderText: prev.billHeaderText ?? billSettings.billHeaderText ?? '',
      thankYouMessage: prev.thankYouMessage ?? billSettings.thankYouMessage ?? 'Thank you for your business!',
      showTokenNumber: prev.showTokenNumber ?? billSettings.showTokenNumber ?? true,
      showRestaurantInfo: prev.showRestaurantInfo ?? billSettings.showRestaurantInfo ?? true,
      showPhoneNumber: prev.showPhoneNumber ?? billSettings.showPhoneNumber ?? true,
      showLogo: prev.showLogo ?? billSettings.showLogo ?? true,
      logoUrl: billSettings.logoUrl !== undefined ? billSettings.logoUrl : (prev.logoUrl || ''),
      restaurantAddress: billSettings.restaurantAddress !== undefined ? billSettings.restaurantAddress : (prev.restaurantAddress || ''),
      restaurantPhone: billSettings.restaurantPhone !== undefined ? billSettings.restaurantPhone : (prev.restaurantPhone || ''),
      itemTaxDisplay: prev.itemTaxDisplay ?? billSettings.itemTaxDisplay ?? 'none',
      upiVpa: prev.upiVpa ?? (billSettings.upiVpa || billSettings.upiId || ''),
      registerAutoCloseTime: prev.registerAutoCloseTime ?? billSettings.registerAutoCloseTime ?? '23:59',
      kotPrinterName: prev.kotPrinterName ?? billSettings.kotPrinterName ?? (localStorage.getItem('kot_printer_name') || ''),
      billPrinterName: prev.billPrinterName ?? billSettings.billPrinterName ?? (localStorage.getItem('bill_printer_name') || ''),
      labelPrinterName: prev.labelPrinterName ?? (localStorage.getItem('label_printer_name') || ''),
      autoPrintKot: prev.autoPrintKot ?? billSettings.autoPrintKot ?? (localStorage.getItem('auto_print_kot') !== 'false'),
      autoPrintBill: prev.autoPrintBill ?? billSettings.autoPrintBill ?? (localStorage.getItem('auto_print_bill') !== 'false'),
    }));
  }, [billSettings]);

  const isUpiVpaValid = (vpa?: string) => {
    if (!vpa || vpa.trim() === '') return true;
    return /^[a-zA-Z0-9.\-_]+@[a-zA-Z0-9]+$/.test(vpa.trim());
  };

  const isUpiInvalid = formData.upiVpa && !isUpiVpaValid(formData.upiVpa);

  const handleSave = async () => {
    if (formData.upiVpa && !isUpiVpaValid(formData.upiVpa)) {
      toast.error('Invalid UPI / GPay VPA format! Example: yourstore@oksbi or 9876543210@paytm');
      return;
    }
    savePrinterSettings({
      kotPrinterName: formData.kotPrinterName,
      billPrinterName: formData.billPrinterName,
      labelPrinterName: formData.labelPrinterName,
      autoPrintKot: formData.autoPrintKot,
      autoPrintBill: formData.autoPrintBill,
    });
    mutation.mutate(formData);
  };

  const handleTestPrintKot = async () => {
    try {
      toast.loading('Sending test ticket to KOT printer...', { id: 'test-kot' });
      await printKOTTicket({
        tokenNumber: 'KOT-99',
        orderType: 'Test Kitchen Order',
        tableName: 'Table 1',
        time: new Date(),
        items: [
          { name: 'Special Chocolate Truffle Cake', quantity: 2, unit: 'pcs', notes: 'Extra chocolate syrup' },
          { name: 'Caramel Macchiato', quantity: 1, unit: 'cup', notes: 'Hot, extra foam' },
        ]
      }, formData.restaurantName || 'SmartGoNext Bakery', { kotPrinterName: formData.kotPrinterName });
      toast.success(`Test KOT sent to: ${formData.kotPrinterName || 'Default printer'}`, { id: 'test-kot' });
    } catch (e: any) {
      toast.error('Test KOT print failed: ' + (e?.message || String(e)), { id: 'test-kot' });
    }
  };

  const handleTestPrintBill = async () => {
    try {
      toast.loading('Sending test receipt to Bill printer...', { id: 'test-bill' });
      const testHtml = `
        <!DOCTYPE html><html><body style="font-family:'Courier New',monospace;width:80mm;padding:8px;text-align:center;">
          <h3 style="font-weight:900;">${formData.restaurantName || 'SmartGoNext Bakery'}</h3>
          <div style="border-top:1px dashed #000;margin:6px 0;"></div>
          <div style="font-weight:700;">TEST BILL RECEIPT</div>
          <div style="font-size:9pt;color:#555;margin:4px 0;">${new Date().toLocaleString('en-IN')}</div>
          <div style="border-top:1px dashed #000;margin:6px 0;"></div>
          <div style="display:flex;justify-content:space-between;font-size:10pt;padding:2px 0;">
            <span>Sample Item</span><span>₹100.00</span>
          </div>
          <div style="border-top:1px dashed #000;margin:6px 0;"></div>
          <div style="font-weight:900;font-size:12pt;margin-top:4px;">TOTAL: ₹100.00</div>
          <div style="margin-top:10px;font-size:8pt;color:#666;">Powered by SmartGoNext</div>
        </body></html>
      `;
      await printHtmlOrFallback(testHtml, { deviceName: formData.billPrinterName || undefined });
      toast.success(`Test Bill sent to: ${formData.billPrinterName || 'Default printer'}`, { id: 'test-bill' });
    } catch (e: any) {
      toast.error('Test Bill print failed: ' + (e?.message || String(e)), { id: 'test-bill' });
    }
  };

  if (isLoading) return <div className="p-8 text-center text-text-muted">Loading bill settings...</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-base font-bold text-text-primary flex items-center gap-2">
            <Receipt className="w-5 h-5 text-blue-400" />
            Bill Display Settings
          </h2>
          <p className="text-xs text-text-muted mt-1">Configure how bills and receipts are displayed to customers</p>
        </div>
        <Button 
          size="sm" 
          icon={<Save className="w-3.5 h-3.5" />} 
          onClick={handleSave}
          disabled={mutation.isPending}
        >
          {mutation.isPending ? 'Saving...' : 'Save Changes'}
        </Button>
      </div>

      {/* Bill Header Section */}
      <Card>
        <div className="border-b border-border/50 pb-4 mb-4">
          <h3 className="text-sm font-bold text-text-primary">Bill Header</h3>
          <p className="text-xs text-text-muted mt-1">Content displayed at the top of bills</p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="flex items-center gap-2 mb-2">
              <input
                type="checkbox"
                checked={formData.showLogo ?? true}
                onChange={(e) => setFormData({ ...formData, showLogo: e.target.checked })}
                className="w-4 h-4 rounded border-border text-blue-500"
              />
              <span className="text-xs font-bold text-text-primary">Show Restaurant Small Logo on Top</span>
            </label>

            {formData.showLogo && (
              <div className="mt-3 p-3.5 rounded-xl bg-bg-tertiary border border-border/50 space-y-3">
                <div className="flex flex-col sm:flex-row items-center gap-3">
                  {formData.logoUrl ? (
                    <div className="w-16 h-16 rounded-lg border border-border overflow-hidden bg-white/10 shrink-0 flex items-center justify-center p-1.5 shadow-sm">
                      <img src={resolveImageUrl(formData.logoUrl)} alt="Receipt Logo" className="max-h-full max-w-full object-contain" />
                    </div>
                  ) : (
                    <div className="w-16 h-16 rounded-lg border border-dashed border-border flex items-center justify-center shrink-0 text-text-muted text-[9px] text-center p-1 bg-bg-primary">
                      No Logo Selected
                    </div>
                  )}

                  <div className="flex-1 space-y-2 w-full">
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <label className="cursor-pointer inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-all shrink-0">
                        <UploadCloud className="w-3.5 h-3.5" />
                        {isUploadingLogo ? 'Uploading...' : 'Upload Logo File'}
                        <input 
                          type="file" 
                          accept="image/png, image/jpeg, image/jpg, image/webp, image/svg+xml" 
                          onChange={handleLogoFileUpload} 
                          disabled={isUploadingLogo}
                          className="hidden" 
                        />
                      </label>

                      <Input 
                        value={formData.logoUrl || ''} 
                        onChange={(e) => setFormData({ ...formData, logoUrl: e.target.value })} 
                        placeholder="Or paste image URL (https://...)" 
                        className="flex-1 text-xs"
                      />
                    </div>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-blue-500/5 border border-blue-500/20 text-[10px] space-y-1">
                  <p className="font-bold text-blue-400 flex items-center gap-1">
                    <Info className="w-3 h-3" /> Recommended Logo Dimensions for Receipts & Bills:
                  </p>
                  <p className="text-text-muted leading-relaxed">
                    • <strong>Best Size:</strong> Square 300×300 px or 512×512 px (Horizontal 400×200 px).<br />
                    • <strong>Format:</strong> PNG or SVG (Transparent background renders cleanest on thermal printouts & PDF reports).<br />
                    • <strong>Max Size:</strong> 2 MB.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="flex items-center gap-2 mb-2">
              <input
                type="checkbox"
                checked={formData.showRestaurantInfo ?? true}
                onChange={(e) => setFormData({ ...formData, showRestaurantInfo: e.target.checked })}
                className="w-4 h-4 rounded border-border text-blue-500"
              />
              <span className="text-xs font-bold text-text-primary">Show Restaurant Name & Address</span>
            </label>
          </div>

          <div>
            <label className="flex items-center gap-2 mb-2">
              <input
                type="checkbox"
                checked={formData.showPhoneNumber ?? true}
                onChange={(e) => setFormData({ ...formData, showPhoneNumber: e.target.checked })}
                className="w-4 h-4 rounded border-border text-blue-500"
              />
              <span className="text-xs font-bold text-text-primary">Show Phone Number</span>
            </label>
          </div>

          <div>
            <label className="flex items-center gap-2 mb-2">
              <input
                type="checkbox"
                checked={formData.showTokenNumber ?? true}
                onChange={(e) => setFormData({ ...formData, showTokenNumber: e.target.checked })}
                className="w-4 h-4 rounded border-border text-blue-500"
              />
              <span className="text-xs font-bold text-text-primary">Show Token Number</span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-text-muted uppercase mb-1 block">Custom Address for Bill (Optional)</label>
              <Input
                value={formData.restaurantAddress || ''}
                onChange={(e) => setFormData({ ...formData, restaurantAddress: e.target.value })}
                placeholder="Leave empty to use store profile address"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-text-muted uppercase mb-1 block">Custom Phone for Bill (Optional)</label>
              <Input
                value={formData.restaurantPhone || ''}
                onChange={(e) => setFormData({ ...formData, restaurantPhone: e.target.value })}
                placeholder="Leave empty to use store profile phone"
              />
            </div>
          </div>

          <div className={cn(
            "p-3.5 rounded-xl transition-all space-y-2 border",
            isUpiInvalid ? "bg-red-500/10 border-red-500/50" : "bg-purple-500/10 border-purple-500/20"
          )}>
            <label className="text-xs font-bold text-purple-400 uppercase flex items-center justify-between">
              <span className="flex items-center gap-1.5">📱 UPI / GPay Merchant VPA ID (For Dynamic QR Code)</span>
              {formData.upiVpa && !isUpiInvalid && (
                <span className="text-[10px] text-emerald-400 font-bold flex items-center gap-1">✓ Valid VPA Format</span>
              )}
            </label>
            <Input
              value={formData.upiVpa || ''}
              onChange={(e) => setFormData({ ...formData, upiVpa: e.target.value })}
              placeholder="e.g. yourstore@oksbi or 9876543210@paytm"
              className={cn(
                "text-xs font-mono font-bold transition-colors",
                isUpiInvalid && "border-red-500 text-red-400 focus:border-red-500 focus:ring-red-500"
              )}
            />
            {isUpiInvalid ? (
              <p className="text-[11px] font-bold text-red-400 flex items-center gap-1 animate-bounce">
                <span>❌</span> Invalid UPI VPA handle. Must match format username@bank (e.g. yourstore@oksbi or 9876543210@paytm)
              </p>
            ) : (
              <p className="text-[10px] text-text-muted">
                Enter your UPI ID (GPay / Paytm / PhonePe VPA). This generates the customer display QR code automatically on POS checkout.
              </p>
            )}
          </div>

          <div>
            <label className="text-xs font-bold text-text-muted uppercase mb-2 block">Custom Header Text (Optional)</label>
            <textarea
              value={formData.billHeaderText || ''}
              onChange={(e) => setFormData({ ...formData, billHeaderText: e.target.value })}
              placeholder="Leave empty for default format"
              className="glass-input w-full h-20 text-xs p-2 rounded"
            />
          </div>
        </div>
      </Card>

      {/* Cash Register Auto-Close Settings */}
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <div className="border-b border-border/50 pb-4 mb-4">
          <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
            🏦 Cash Register Auto-Close Cutoff Time
          </h3>
          <p className="text-xs text-text-muted mt-1">Set the daily time when open register shifts automatically close</p>
        </div>

        <div className="space-y-4">
          <div className="max-w-xs">
            <label className="text-xs font-bold text-text-muted uppercase mb-1.5 block">Daily Auto-Close Time (HH:MM)</label>
            <Input
              type="time"
              value={formData.registerAutoCloseTime || '23:59'}
              onChange={(e) => setFormData({ ...formData, registerAutoCloseTime: e.target.value })}
              className="font-mono font-bold text-sm"
            />
          </div>
          <p className="text-[11px] text-text-muted leading-relaxed">
            ⚡ At this set cutoff time (default <strong>23:59</strong>), if any cashier register session was left open, the backend automatically calculates total cash collections, closes the shift cleanly, and resets the POS top navbar to <strong>Open Register</strong> for the next day's cashier.
          </p>
        </div>
      </Card>

      {/* Tax & Items Display */}
      <Card>
        <div className="border-b border-border/50 pb-4 mb-4">
          <h3 className="text-sm font-bold text-text-primary">Items & Taxes Display</h3>
          <p className="text-xs text-text-muted mt-1">How items and taxes appear on bills</p>
        </div>

        <div className="space-y-4">
          <div>
            <label className="text-xs font-bold text-text-muted uppercase mb-2 block">Item Tax Details on Bill</label>
            <select
              value={formData.itemTaxDisplay || 'none'}
              onChange={(e) => setFormData({ ...formData, itemTaxDisplay: e.target.value })}
              className="glass-input h-10 text-xs w-full max-w-md"
            >
              <option value="none">Remove Item Tax Details (Clean Bill + Summary at Bottom)</option>
              <option value="item_level">Show Per-Item Tax Percentage</option>
            </select>
          </div>

          <div>
            <label className="flex items-center gap-2 mb-2">
              <input
                type="checkbox"
                checked={formData.showGST ?? false}
                onChange={(e) => setFormData({ ...formData, showGST: e.target.checked })}
                className="w-4 h-4 rounded border-border text-blue-500"
              />
              <span className="text-xs font-bold text-text-primary">Show GST Breakdown as Separate Lines (SGST/CGST)</span>
            </label>
            <p className="text-[10px] text-text-muted ml-6 -mt-1">If unchecked, total tax is displayed as single summary line</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
            <div>
              <label className="flex items-center gap-2 mb-2">
                <input
                  type="checkbox"
                  checked={formData.showUnitForKOT ?? false}
                  onChange={(e) => setFormData({ ...formData, showUnitForKOT: e.target.checked })}
                  className="w-4 h-4 rounded border-border text-blue-500"
                />
                <span className="text-xs font-bold text-text-primary">Show Unit for KOT Items</span>
              </label>
              <p className="text-[10px] text-text-muted ml-6">KOT items: qty, rate, name</p>
            </div>

            <div>
              <label className="flex items-center gap-2 mb-2">
                <input
                  type="checkbox"
                  checked={formData.showUnitForNonKOT ?? true}
                  onChange={(e) => setFormData({ ...formData, showUnitForNonKOT: e.target.checked })}
                  className="w-4 h-4 rounded border-border text-blue-500"
                />
                <span className="text-xs font-bold text-text-primary">Show Unit for Non-KOT Items</span>
              </label>
              <p className="text-[10px] text-text-muted ml-6">Non-KOT: unit, MRP, qty, total</p>
            </div>
          </div>
        </div>
      </Card>

      {/* Loyalty & Footer */}
      <Card>
        <div className="border-b border-border/50 pb-4 mb-4">
          <h3 className="text-sm font-bold text-text-primary">Loyalty & Footer</h3>
          <p className="text-xs text-text-muted mt-1">Loyalty discount and thank you message</p>
        </div>

        <div className="space-y-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-bold text-text-muted uppercase">Loyalty Discount Format</label>
            <select
              value={formData.loyaltyDiscountFormat || 'small_line'}
              onChange={(e) => setFormData({ ...formData, loyaltyDiscountFormat: e.target.value })}
              className="glass-input h-10 text-xs"
            >
              <option value="small_line">One line: "Loyalty Discount: -₹X"</option>
              <option value="full_section">Full section with points breakdown</option>
              <option value="hidden">Don't show on bill</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-bold text-text-muted uppercase mb-2 block">Thank You Message</label>
            <Input
              value={formData.thankYouMessage || ''}
              onChange={(e) => setFormData({ ...formData, thankYouMessage: e.target.value })}
              placeholder="Thank you for your business!"
              maxLength={80}
            />
            <p className="text-[10px] text-text-muted mt-1">Shown at bottom of bill ({formData.thankYouMessage?.length || 0}/80 chars)</p>
          </div>
        </div>
      </Card>

      {/* Printer & KOT Hardware Configuration */}
      <Card className="border-purple-500/30 bg-purple-500/5">
        <div className="border-b border-border/50 pb-4 mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
              <Printer className="w-5 h-5 text-purple-400" />
              Printer & Dedicated KOT Setup
            </h3>
            <p className="text-xs text-text-muted mt-1">
              Configure dedicated separate printers for Customer Bills and Kitchen Order Tickets (KOT).
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={fetchPrinters}
            disabled={loadingPrinters}
            className="text-xs flex items-center gap-1.5"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loadingPrinters && "animate-spin")} />
            {loadingPrinters ? 'Detecting...' : 'Refresh Printers'}
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Customer Bill Printer */}
          <div className="bg-bg-secondary/40 border border-border/50 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-text-primary uppercase flex items-center gap-1.5">
                <Receipt className="w-4 h-4 text-blue-400" />
                Customer Bill / Receipt Printer
              </label>
              <span className="text-[10px] text-text-muted">Final receipt / tokens</span>
            </div>

            <select
              value={formData.billPrinterName || ''}
              onChange={(e) => setFormData({ ...formData, billPrinterName: e.target.value })}
              className="glass-input h-10 text-xs w-full font-bold"
            >
              <option value="">System Default Printer</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.displayName || p.name} {p.isDefault ? '(Default)' : ''}
                </option>
              ))}
            </select>

            <div className="pt-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={formData.autoPrintBill ?? true}
                  onChange={(e) => setFormData({ ...formData, autoPrintBill: e.target.checked })}
                  className="w-4 h-4 rounded border-border text-blue-500"
                />
                <span className="text-xs font-bold text-text-primary">Auto-Print Bill Receipt on Payment</span>
              </label>
              <p className="text-[10px] text-text-muted ml-6">Prints full customer bill automatically upon successful payment.</p>
            </div>

            <div className="pt-2 border-t border-border/30">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleTestPrintBill}
                className="w-full text-xs font-bold"
              >
                Test Bill Printer
              </Button>
            </div>
          </div>

          {/* Dedicated KOT Printer */}
          <div className="bg-purple-500/10 border border-purple-500/30 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-purple-300 uppercase flex items-center gap-1.5">
                <Printer className="w-4 h-4 text-purple-400" />
                Dedicated KOT (Kitchen) Printer
              </label>
              <span className="text-[10px] font-bold text-amber-400 bg-amber-400/10 px-2 py-0.5 rounded">KOT Items Only</span>
            </div>

            <select
              value={formData.kotPrinterName || ''}
              onChange={(e) => setFormData({ ...formData, kotPrinterName: e.target.value })}
              className="glass-input h-10 text-xs w-full font-bold border-purple-500/40"
            >
              <option value="">None / Disabled (or same as default)</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.displayName || p.name} {p.isDefault ? '(Default)' : ''}
                </option>
              ))}
            </select>

            <div className="pt-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={formData.autoPrintKot ?? true}
                  onChange={(e) => setFormData({ ...formData, autoPrintKot: e.target.checked })}
                  className="w-4 h-4 rounded border-purple-500 text-purple-600"
                />
                <span className="text-xs font-bold text-text-primary">Auto-Print KOT on Order Placement</span>
              </label>
              <p className="text-[10px] text-text-muted ml-6">
                When an order contains food/KOT items, automatically sends the ticket to this printer.
              </p>
            </div>

            <div className="p-2.5 rounded-lg bg-bg-secondary/60 border border-border/40 text-[11px] text-text-muted leading-relaxed">
              <p className="font-bold text-emerald-400">Kitchen-Only Guarantee:</p>
              This printer will <strong>ONLY</strong> print KOT dishes with their quantities and chef notes. Non-KOT / retail goods and financial pricing details are completely excluded.
            </div>

            <div className="pt-2 border-t border-purple-500/30">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleTestPrintKot}
                className="w-full text-xs font-bold bg-purple-600/20 hover:bg-purple-600/30 border-purple-500/40 text-purple-200"
              >
                Test KOT Printer
              </Button>
            </div>
          </div>

          {/* Dedicated Barcode / QR Label Printer */}
          <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 space-y-3 md:col-span-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-emerald-700 uppercase flex items-center gap-1.5">
                <Printer className="w-4 h-4 text-emerald-600" />
                Dedicated Barcode / QR Label Printer (38×25 mm 2-Up)
              </label>
              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">Auto-Switches on Barcode Print</span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <select
                value={formData.labelPrinterName || ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormData({ ...formData, labelPrinterName: val });
                  savePrinterSettings({ labelPrinterName: val });
                }}
                className="glass-input h-10 text-xs flex-1 font-bold border-emerald-500/40"
              >
                <option value="">Same as Bill / System Default Printer</option>
                {printers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.displayName || p.name} {p.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-text-muted leading-relaxed">
              When you print from <strong>Barcode Print</strong>, the app automatically sends directly to this label printer — no manual printer switching!
              When printing bills/tokens, it automatically switches back to the <strong>Bill / Token Printer</strong>.
              <br />
              <strong>Tip (Desktop App):</strong> Electron prints 100% silently with zero popup dialog. If using Chrome directly, add <code className="px-1 py-0.5 rounded bg-slate-200 text-slate-900 font-mono text-[10px]">--kiosk-printing</code> to the Chrome shortcut.
            </p>
          </div>
        </div>
      </Card>

      {/* Preview Info */}
      <Card className="bg-blue-500/5 border-blue-500/30">
        <div className="flex items-start gap-3">
          <Info className="w-4 h-4 text-blue-400 mt-0.5 flex-shrink-0" />
          <div className="text-[11px] text-text-muted leading-relaxed">
            <p className="font-bold text-blue-400 mb-1">Bill Format Preview:</p>
            <p>Restaurant Name/Address/Phone → Token # → [KOT Items: name, qty, rate] → [Non-KOT Items: name, unit, MRP, qty, total] → Subtotal → Taxes → Loyalty Discount → Total → Thank You Message</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
