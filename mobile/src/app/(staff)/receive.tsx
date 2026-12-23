import { useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { api, type Page, type StaffProduct, type StockMovement } from '../../lib/api';
import { deliveryRequest } from '../../lib/packing.mjs';
import { Screen, Button, ErrorNotice, Loading, PageIntro, colors, styles } from '../../components/ui';
import { SearchBox, MaterialRow, Pager } from '../../components/inventory';
import { DeskIcon } from '../../features/desk/DeskIcon';
import { Field } from '../../features/admin/Controls';
export default function Receive() {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [lowStock, setLowStock] = useState(false);
  const [product, setProduct] = useState<StaffProduct | null>(null);
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(false);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const submitting = useRef(false);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['products', q, page, lowStock],
    queryFn: () => api<Page<StaffProduct>>(`/products?q=${encodeURIComponent(q)}&page=${page}&lowStock=${lowStock}`),
  });
  const mutation = useMutation({
    mutationFn: async () => {
      if (!product) throw new Error('Select a product');
      const request = deliveryRequest(retry, product._id, Number(qty), note, randomUUID);
      return api<StockMovement>(`/products/${product._id}/movements`, {
        method: 'POST',
        body: request.body,
        key: request.key,
      });
    },
    onSettled: () => { submitting.current = false; },
    onSuccess: async (movement) => {
      setProduct((current) => current && { ...current, stock: movement.balanceAfter });
      setSaved(true);
      setQty('');
      setNote('');
      retry.current = null;
      await Promise.all([
        client.invalidateQueries({ queryKey: ['products'] }),
        client.invalidateQueries({ queryKey: ['movements', product?._id] }),
        client.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    },
  });
  const isReceipt = Boolean(product);
  const { isPending, reset } = mutation;
  const header = useMemo(() => isReceipt ? {
    title: 'Stock receipt',
    headerBackVisible: false,
    gestureEnabled: false,
    headerLeft: () => (
      <Pressable accessibilityRole="button" accessibilityLabel="Back to Stock"
        accessibilityState={{ disabled: isPending }} disabled={isPending}
        style={{ minWidth: 44, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }}
        onPress={() => {
          if (submitting.current) return;
          Keyboard.dismiss();
          setProduct(null);
          setQty('');
          setNote('');
          setSaved(false);
          reset();
        }}>
        <View style={{ transform: [{ rotate: '180deg' }] }}>
          <DeskIcon name="chevron" color={colors.accent} size={16} />
        </View>
        <Text style={[styles.label, { marginBottom: 0, color: colors.accent }]}>Stock</Text>
      </Pressable>
    ),
  } : {
    title: 'Material stock',
    headerBackVisible: undefined,
    gestureEnabled: undefined,
    headerLeft: undefined,
  }, [isReceipt, isPending, reset]);
  const valid = /^\d{1,5}$/.test(qty) && Number(qty) > 0;
  if (product) {
    return (
      <Screen key="receipt" footer={<>
        <ErrorNotice error={mutation.error} />
        {saved ? <Text accessibilityRole="alert" style={styles.chip}>Receipt recorded</Text> : (
          !valid && <Text style={styles.caption}>Enter 1–99,999 whole units to record this receipt.</Text>
        )}
        <Button title={isPending ? 'Recording receipt…' : 'Record receipt'} disabled={!valid || isPending} onPress={() => {
          if (!valid || submitting.current) return;
          Keyboard.dismiss();
          submitting.current = true;
          mutation.mutate();
        }} />
      </>}>
        <Stack.Screen options={header} />
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.title}>{product.name}</Text>
          <Text style={styles.caption}>{product.sku}</Text>
          <Text style={styles.chip}>{product.stock} units available</Text>
          <Button title="View stock movements" secondary disabled={mutation.isPending} onPress={() => {
            router.push({ pathname: '/movements/[id]', params: { id: product._id, name: product.name } });
          }} />
        </View>
        <View style={styles.card}>
          <Field label="Units received" accessibilityHint="Enter a whole number from 1 to 99,999."
            value={qty} onChangeText={(value) => { setQty(value); setSaved(false); }} keyboardType="number-pad" editable={!isPending} maxLength={5} />
          <Field label="Supplier, lot or weigh slip reference" placeholder="Optional reference" value={note} onChangeText={setNote} editable={!mutation.isPending} maxLength={200} />
        </View>
      </Screen>
    );
  }
  return (
    <Screen key="stock" refresh={query}>
      <Stack.Screen options={header} />
      <PageIntro title="Material stock" description="Select a grade to receive stock or review its movements." />
      <SearchBox value={search} change={setSearch} submit={() => { setQ(search.trim()); setPage(1); }}
        clear={() => { setSearch(''); setQ(''); setPage(1); }} />
      <View style={styles.row}>
        <View style={styles.pair}>
          {query.data && <Text accessibilityLiveRegion="polite" style={styles.caption}>
            {query.data.total} {query.data.total === 1 ? 'material' : 'materials'}
          </Text>}
        </View>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: lowStock }}
          accessibilityLabel="Low stock only" onPress={() => { setLowStock(!lowStock); setPage(1); }}
          style={[styles.button, !lowStock && styles.secondary]}>
          <Text style={[styles.buttonText, !lowStock && styles.secondaryText]}>
            {lowStock ? '✓ Low stock only' : 'Low stock only'}
          </Text>
        </Pressable>
      </View>
      <ErrorNotice error={query.error} />
      {query.isPending && <Loading />}
      {query.error && <Button title="Retry materials" onPress={() => { void query.refetch(); }} />}
      {!query.error && query.data?.total === 0 && (
        <Text style={styles.sub}>{lowStock
          ? q ? 'No low-stock materials match your search. Clear search or turn off Low stock only.'
            : 'No materials are at or below their stock threshold. Turn off Low stock only to see all materials.'
          : q ? 'No materials match your search. Try another grade or SKU.'
            : 'No active materials. Ask an administrator to add a grade.'}</Text>
      )}
      {query.data?.items.map((item) => (
        <MaterialRow key={item._id} item={item} action="Open stock for" select={() => setProduct(item)} />
      ))}
      {query.data && <Pager page={page} limit={query.data.limit} total={query.data.total} change={setPage} />}
    </Screen>
  );
}
