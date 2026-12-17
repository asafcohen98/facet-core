import { Badge, Container, Group, List, Stack, Text, Title } from '@mantine/core';
import { studioSections } from './sections';

export function App() {
  return (
    <Container size="sm" py="xl">
      <Stack gap="md">
        <Group justify="space-between">
          <Title order={1}>Facet Studio</Title>
          <Badge variant="light">Skeleton</Badge>
        </Group>
        <Text c="dimmed">
          Decide what each customer tier, role and account can see and do with your product, wherever
          they use it.
        </Text>
        <List data-testid="studio-sections">
          {studioSections.map((s) => (
            <List.Item key={s.id}>
              <Text span fw={600}>
                {s.title}
              </Text>{' '}
              <Text span c="dimmed">
                {s.summary}
              </Text>
            </List.Item>
          ))}
        </List>
      </Stack>
    </Container>
  );
}
