-- Remove pre-seeded interest groups (hiking, board games, football, run club, photo walk)
delete from public.interest_groups
where id in ('hiking', 'board-games', 'football', 'run-club', 'photo-walk');
