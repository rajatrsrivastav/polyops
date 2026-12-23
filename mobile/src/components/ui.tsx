import { RefreshControl, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors } from './theme';
export { colors } from './theme';
export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  content: { padding: 16, gap: 14, flexGrow: 1 },
  heading: { fontWeight: '700', fontSize: 32, color: colors.ink, letterSpacing: -0.9 },
  sub: { color: colors.muted, fontSize: 16, lineHeight: 24 },
  eyebrow: { fontSize: 12, letterSpacing: 2, color: colors.muted, fontWeight: '600' },
  card: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    borderRadius: 16,
    padding: 15,
    gap: 12,
  },
  title: { color: colors.ink, fontSize: 17, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  input: {
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    minHeight: 50,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink, marginBottom: 7 },
  error: {
    color: '#92362E',
    fontSize: 16,
    padding: 14,
    backgroundColor: '#FFF0EB',
    borderRadius: 12,
  },
  button: {
    minHeight: 50,
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.ink,
  },
  buttonText: { fontSize: 16, color: '#FFF', fontWeight: '600' },
  secondary: { backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1 },
  secondaryText: { color: colors.ink },
  disabled: { opacity: 0.5 },
  badge: {
    color: '#7D510D',
    backgroundColor: '#FFF0D2',
    borderRadius: 10,
    paddingVertical: 5,
    paddingHorizontal: 9,
    textTransform: 'capitalize',
    fontSize: 14,
    overflow: 'hidden',
  },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: 8 },
  intro: { gap: 5, paddingTop: 3, paddingBottom: 4 },
  foot: { backgroundColor: colors.surface, borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, padding: 12, gap: 8 },
  pair: { flex: 1, gap: 3 },
  caption: { color: colors.muted, fontSize: 15, lineHeight: 21 },
  amount: { color: colors.ink, fontWeight: '700', fontSize: 19, fontVariant: ['tabular-nums'] },
  chip: { backgroundColor: colors.wash, color: colors.accent, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 5, fontWeight: '700', overflow: 'hidden', alignSelf: 'flex-start' },
});
type ScreenProps = {
  children: ReactNode;
  footer?: ReactNode;
  top?: boolean;
  refresh?: { isRefetching: boolean; refetch: () => Promise<unknown> };
};
export function Screen({ children, footer, top, refresh }: ScreenProps) {
  return (
    <SafeAreaView style={styles.screen} edges={top ? ['top', 'bottom', 'left', 'right'] : ['left', 'right']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView
          refreshControl={refresh ? <RefreshControl refreshing={refresh.isRefetching} onRefresh={() => void refresh.refetch()} /> : undefined}
          contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {children}
        </ScrollView>
        {footer ? <View style={styles.foot}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
export function PageIntro({ title, description }: { title: string; description?: string }) {
  return (
    <View style={styles.intro}>
      <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
      {description ? <Text style={styles.sub}>{description}</Text> : null}
    </View>
  );
}
export function Button({
  title,
  onPress,
  disabled,
  secondary,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        (pressed || disabled) && styles.disabled,
      ]}
      onPress={onPress}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{title}</Text>
    </Pressable>
  );
}
export function Loading() {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading factory operations" style={{ gap: 12 }}>
      {[0, 1, 2].map(row => (
        <View key={row} style={[styles.card, styles.row]}>
          <View style={{ flex: 1, gap: 9 }}>
            <View style={{ height: 16, width: row === 1 ? '55%' : '75%', backgroundColor: colors.line, borderRadius: 6 }} />
            <View style={{ height: 12, width: '45%', backgroundColor: colors.wash, borderRadius: 6 }} />
          </View>
          <View style={{ height: 28, width: 62, backgroundColor: colors.wash, borderRadius: 12 }} />
        </View>
      ))}
    </View>
  );
}
export function ErrorNotice({ error }: { error: Error | null }) {
  return error ? (
    <Text accessibilityRole="alert" style={styles.error}>
      {error.message}
    </Text>
  ) : null;
}
