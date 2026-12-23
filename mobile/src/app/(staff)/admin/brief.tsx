import { formatDateTime } from '../../../features/desk/orderDisplay';
import { Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { Button, Loading, ErrorNotice, PageIntro, Screen, colors, styles } from '../../../components/ui';
import { money, type Brief } from '../../../features/admin/data';

export default function WeeklyBrief() {
  const mutation = useMutation({
    mutationFn: () => api<Brief>('/ai/weekly-brief', { method: 'POST', body: {} }),
  });
  const brief = mutation.data;
  return (
    <Screen footer={!brief || brief.provider === 'template' ? (
      <Button title={mutation.isPending ? 'Preparing brief…' : brief ? 'Regenerate brief' : 'Prepare weekly brief'} disabled={mutation.isPending} onPress={() => mutation.mutate()} />
    ) : undefined}>
      <PageIntro title="Weekly brief" description="A summary based on aggregate orders and stock." />
      <ErrorNotice error={mutation.error} />
      {mutation.isPending ? <Loading /> : brief ? (
        <>
          <View style={[styles.card, { borderLeftWidth: 3, borderLeftColor: colors.accent }]}>
            <Text style={styles.chip}>{brief.provider === 'gemini' ? 'AI assisted' : 'Template summary'}{brief.cached ? ' · Saved' : ''}</Text>
            <Text style={[styles.heading, { color: colors.ink }]}>{brief.headline}</Text>
            <Text style={[styles.caption, { color: colors.muted }]}>Seven-day snapshot as of generation</Text>
            {brief.generatedAt && <Text style={styles.caption}>Generated {formatDateTime(brief.generatedAt)} IST</Text>}
          </View>
          <View style={styles.card}>
            <Text accessibilityRole="header" style={styles.title}>Highlights</Text>
            {brief.bullets.map((point, index) => <Text key={index} style={styles.sub}>• {point}</Text>)}
          </View>
          {!!brief.risks.length && <View style={[styles.card, { backgroundColor: colors.clay }]}>
            <Text accessibilityRole="header" style={styles.title}>Items to review</Text>
            {brief.risks.map((risk, index) => <Text key={index} style={styles.sub}>• {risk}</Text>)}
          </View>}
          <View style={styles.card}>
            <Text accessibilityRole="header" style={styles.title}>Source figures</Text>
            <Text style={styles.amount}>{money(brief.source.revenuePaise)}</Text>
            <Text style={styles.caption}>{brief.source.orderCount} orders · {brief.source.units} units</Text>
          </View>
        </>
      ) : (
        <View style={styles.card}>
          <Text style={styles.title}>Order and stock summary</Text>
          <Text style={styles.sub}>Review highlights and source figures from the last seven India calendar days.</Text>
        </View>
      )}
    </Screen>
  );
}
