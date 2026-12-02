import { useEffect, useState, useCallback } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import {
    ActionIcon, Anchor, Badge, Container, Group, Loader, Table, Text, Tooltip,
} from '@mantine/core';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { BASE_URL } from '../config';

const Provenance = () => {
    const [coins, setCoins] = useState(null);
    const [copied, setCopied] = useState(null);

    const load = useCallback(() => {
        setCoins(null);
        axios.get(`${BASE_URL}/coins/no-provenance`)
            .then(res => setCoins(res.data))
            .catch(() => setCoins([]));
    }, []);

    useEffect(() => { load(); }, [load]);

    const copy = (id) => {
        navigator.clipboard.writeText(`${window.location.origin}/item/${id}`);
        setCopied(id);
        setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    };

    if (coins === null) return <Container size="lg" py="lg"><Loader /></Container>;

    const rows = coins.map((c) => (
        <Table.Tr key={c._id}>
            <Table.Td>
                <Anchor component={Link} to={`/item/${c._id}`} size="sm">
                    {c.ruler || c.issuer}
                </Anchor>
            </Table.Td>
            <Table.Td size="sm">{c.denomination}</Table.Td>
            <Table.Td size="sm">{c.year}</Table.Td>
            <Table.Td size="sm" c="dimmed">{(c.reference || '').split('\n')[0]}</Table.Td>
            <Table.Td size="xs" c="dimmed" visibleFrom="sm">{c.ocreId || c.numistaNumber || ''}</Table.Td>
            <Table.Td size="xs" c="dimmed" visibleFrom="sm">{(c.dateAdded || '').slice(0, 10)}</Table.Td>
            <Table.Td>
                <Tooltip label="Copy link">
                    <ActionIcon variant="subtle" color="gray" onClick={() => copy(c._id)}>
                        {copied === c._id ? <Check size={14} color="teal" /> : <Copy size={14} />}
                    </ActionIcon>
                </Tooltip>
            </Table.Td>
        </Table.Tr>
    ));

    return (
        <Container size="lg" py="lg">
            <Group justify="space-between" mb="md">
                <Group gap="sm">
                    <Text fw={700} size="xl">Missing Provenance</Text>
                    {coins.length > 0 && <Badge color="orange">{coins.length}</Badge>}
                </Group>
                <ActionIcon variant="default" onClick={load} aria-label="Refresh">
                    <RefreshCw size={16} />
                </ActionIcon>
            </Group>
            {coins.length === 0 ? (
                <Text c="dimmed">Every coin has its provenance filled in.</Text>
            ) : (
                <Table highlightOnHover verticalSpacing="xs">
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>Ruler</Table.Th>
                            <Table.Th>Denomination</Table.Th>
                            <Table.Th>Year</Table.Th>
                            <Table.Th>Reference</Table.Th>
                            <Table.Th visibleFrom="sm">Catalogue id</Table.Th>
                            <Table.Th visibleFrom="sm">Added</Table.Th>
                            <Table.Th />
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>{rows}</Table.Tbody>
                </Table>
            )}
        </Container>
    );
};

export default Provenance;
