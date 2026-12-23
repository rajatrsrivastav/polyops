import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Children } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { deliveryRequest } from '../src/lib/packing.mjs';

function load(file, mocks) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', code)(
    name => name === 'react/jsx-runtime' ? jsxRuntime : mocks[name], exports,
  );
  return exports;
}

function elements(node) {
  return Children.toArray(node).flatMap(child => typeof child === 'object'
    ? [child, ...elements(child.props.children)] : []);
}

const native = {
  View: 'View', Text: 'Text', Pressable: 'Pressable', TextInput: 'TextInput',
  StyleSheet: { create: styles => styles }, Keyboard: { dismiss() {} },
};
const ui = {
  Screen: 'Screen', Button: 'Button', ErrorNotice: 'ErrorNotice', PageIntro: 'Intro', colors: {},
  styles: { pair: { flex: 1 } },
};

test('AC63: Stock shows a matching grade and an ambiguous receipt retry keeps its key and draft', async () => {
  const state = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  let queryOptions;
  let mutations = 0;
  let resetCount = 0;
  let receiptAttempt;
  let receiptError = null;
  const apiCalls = [];
  const receipts = [];
  let keysCreated = 0;
  const reset = () => { resetCount++; receiptError = null; };
  const material = { _id: 'pp-demo', name: 'PP Black', sku: 'PP-BLACK', stock: 5 };
  let query = { data: { total: 1, limit: 20, items: [material] }, error: null };
  const { default: Stock } = load('../src/app/(staff)/receive.tsx', {
    react: {
      useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      },
      useRef: initial => {
        const index = refIndex++;
        return refs[index] ?? (refs[index] = { current: initial });
      },
      useMemo: calculate => calculate(),
    },
    'react-native': native,
    'expo-router': { Stack: { Screen: 'StackScreen' } },
    'expo-crypto': { randomUUID: () => `receipt-fixture-${++keysCreated}` },
    '@tanstack/react-query': {
      useQuery: options => { queryOptions = options; return query; },
      useMutation: options => ({
        isPending: false, error: receiptError, reset,
        mutate: () => {
          mutations++;
          receiptAttempt = options.mutationFn().then(
            movement => { receiptError = null; return options.onSuccess(movement); },
            error => { receiptError = error; },
          ).finally(options.onSettled);
        },
      }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
    },
    '../../lib/api': { api: async (path, options) => {
      if (options?.method !== 'POST') {
        apiCalls.push(path);
        return;
      }
      receipts.push({ path, ...options });
      if (receipts.length === 1) throw new Error('Connection lost before the receipt could be confirmed');
      return { balanceAfter: 6 };
    } },
    '../../lib/packing.mjs': { deliveryRequest },
    '../../components/ui': ui,
    '../../components/inventory': { SearchBox: 'SearchBox', MaterialRow: 'MaterialRow', Pager: 'Pager' },
    '../../features/desk/DeskIcon': { DeskIcon: 'Icon' },
    '../../features/admin/Controls': { Field: 'Field' },
  });
  function render() {
    stateIndex = 0;
    refIndex = 0;
    return Stock();
  }
  const control = (screen, type) => elements(screen).find(node => node.type === type).props;

  const initial = render();
  function filterRow(screen) {
    return elements(screen).find(node => node.type === 'View' &&
      Children.toArray(node.props.children).some(child => child.props?.accessibilityLabel === 'Low stock only'));
  }
  function countSlot(screen) {
    const [slot, filter] = Children.toArray(filterRow(screen).props.children);
    assert.equal(slot.type, 'View');
    assert.equal(slot.props.style.flex, 1);
    assert.equal(filter.props.accessibilityLabel, 'Low stock only');
    return slot;
  }
  assert.ok(countSlot(initial).props.children);
  control(initial, 'Pressable').onPress();
  query = { data: undefined, error: null, isPending: true };
  const loading = render();
  assert.equal(countSlot(loading).props.children, undefined);
  assert.equal(control(loading, 'Pressable').accessibilityState.checked, true);
  query = { data: { total: 0, limit: 20, items: [] }, error: null };
  const lowStock = render();
  assert.ok(countSlot(lowStock).props.children);
  assert.equal(control(lowStock, 'Pressable').accessibilityState.checked, true);
  assert.ok(elements(lowStock).some(node => /at or below their stock threshold/.test(node.props.children)));

  control(lowStock, 'SearchBox').change('  PP Black  ');
  control(render(), 'SearchBox').submit();
  const filtered = render();
  assert.ok(elements(filtered).some(node => /No low-stock materials match your search/.test(node.props.children)));
  await queryOptions.queryFn();
  assert.equal(apiCalls.at(-1), '/products?q=PP%20Black&page=1&lowStock=true');

  query = { data: { total: 1, limit: 20, items: [material] }, error: null };
  const positive = render();
  assert.equal(control(positive, 'MaterialRow').item, material);
  assert.ok(!elements(positive).some(node => /No low-stock materials/.test(node.props.children)));
  control(positive, 'MaterialRow').select();
  const receipt = render();
  const header = control(receipt, 'StackScreen').options;
  assert.equal(header.title, 'Stock receipt');
  assert.equal(header.headerBackVisible, false);
  assert.equal(header.headerLeft().props.accessibilityLabel, 'Back to Stock');
  assert.ok(elements(receipt.props.footer).some(node => /Enter 1–99,999 whole units/.test(node.props.children)));
  const invalid = control(receipt.props.footer, 'Button');
  assert.equal(invalid.disabled, true);
  invalid.onPress();
  assert.equal(mutations, 0);

  control(receipt, 'Field').onChangeText('1');
  elements(receipt).find(node => node.type === 'Field' && node.props.label.startsWith('Supplier'))
    .props.onChangeText(' Demo lot ');
  const valid = control(render().props.footer, 'Button');
  assert.equal(valid.disabled, false);
  valid.onPress();
  assert.equal(mutations, 1);
  await receiptAttempt;
  const afterLoss = render();
  assert.equal(control(afterLoss, 'Field').value, '1');
  assert.match(control(afterLoss.props.footer, 'ErrorNotice').error.message, /Connection lost/);
  control(afterLoss.props.footer, 'Button').onPress();
  await receiptAttempt;
  assert.equal(keysCreated, 1);
  assert.deepEqual(receipts, Array(2).fill({
    path: '/products/pp-demo/movements', method: 'POST', key: 'receipt-fixture-1',
    body: { qty: 1, note: 'Demo lot' },
  }));
  assert.ok(elements(render().props.footer).some(node => node.props.children === 'Receipt recorded'));
  control(render(), 'StackScreen').options.headerLeft().props.onPress();
  const list = render();
  assert.equal(resetCount, 1);
  assert.equal(control(list, 'SearchBox').value, '  PP Black  ');
  assert.equal(control(list, 'Pressable').accessibilityState.checked, true);
  assert.equal(control(list, 'StackScreen').options.headerLeft, undefined);
});

test('AC64: shared search submits from the keyboard and icon and exposes clear', () => {
  const { SearchBox } = load('../src/components/inventory.tsx', {
    'react-native': native,
    '../features/desk/DeskIcon': { DeskIcon: 'Icon' },
    '../features/admin/data': {},
    './ui': ui,
  });
  for (const [kind, placeholder] of [['orders', 'Buyer or order code'], ['materials', 'Material grade or SKU']]) {
    const events = [];
    const controls = elements(SearchBox({
      value: 'Demo', kind,
      change: value => events.push(value),
      submit: () => events.push('submit'),
      clear: () => events.push('clear'),
    }));
    const field = controls.find(node => node.type === 'TextInput').props;
    assert.equal(field.placeholder, placeholder);
    field.onChangeText('updated');
    assert.deepEqual(events, ['updated']);
    field.onSubmitEditing();
    controls.find(node => node.props.accessibilityLabel === `Search ${kind}`).props.onPress();
    controls.find(node => node.props.accessibilityLabel === 'Clear search').props.onPress();
    assert.deepEqual(events, ['updated', 'submit', 'submit', 'clear']);
  }
});

test('AC65: Dispatch search and date controls retain separate API filters', async () => {
  const state = [];
  let index = 0;
  let request;
  const paths = [];
  let owner = true;
  const { default: Dispatch } = load('../src/app/(staff)/dispatch.tsx', {
    react: {
      memo: component => component,
      useState: initial => {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
      },
    },
    'react-native': { ...native, FlatList: 'FlatList', ScrollView: 'ScrollView', Platform: { OS: 'ios' }, KeyboardAvoidingView: 'Avoid' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
    'expo-router': {},
    '@tanstack/react-query': {
      useQuery: options => {
        if (options.queryKey[0] === 'me') return { data: { role: owner ? 'owner' : 'staff' } };
        request = options.queryFn;
        return { data: { items: [], limit: 20, total: 0 } };
      },
    },
    '../../lib/api': { api: async path => { paths.push(path); } },
    '../../components/ui': ui,
    '../../components/inventory': { SearchBox: 'SearchBox', Pager: 'Pager' },
    '../../features/desk/DeskIcon': { DeskIcon: 'Icon' },
    '../../features/desk/orderDisplay': {},
  });
  function header() {
    index = 0;
    return elements(elements(Dispatch()).find(node => node.type === 'FlatList').props.ListHeaderComponent);
  }
  const control = selector => header().find(node => selector(node.props, node.type))?.props;
  const field = label => control(props => props.accessibilityLabel === label);
  const button = title => control(props => props.title === title);
  const search = () => control((_, type) => type === 'SearchBox');
  control(props => props.accessibilityState?.expanded === false).onPress();
  field('Start date').onChangeText('2026-11-20');
  field('End date').onChangeText('2026-11-25');
  search().change('  PO-0001  ');
  search().submit();
  header();
  await request();
  assert.equal(paths.at(-1), '/orders?page=1&status=pending&q=PO-0001');
  button('Apply dates').onPress();
  header();
  await request();
  assert.equal(paths.at(-1), '/orders?page=1&status=pending&q=PO-0001&from=2026-11-20&to=2026-11-25');
  search().clear();
  header();
  await request();
  assert.equal(paths.at(-1), '/orders?page=1&status=pending&q=&from=2026-11-20&to=2026-11-25');

  owner = false;
  assert.equal(button('Apply dates'), undefined);
  await request();
  assert.equal(paths.at(-1), '/orders?page=1&status=pending&q=');
});
