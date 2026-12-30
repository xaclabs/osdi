-- Track distinct-thread reply/assistance contributions across GitHub Issues, Discussions, and Discord Forums.
ALTER TABLE contributor_stats ADD COLUMN issues_replied INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contributor_stats ADD COLUMN discord_posts_opened INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contributor_stats ADD COLUMN community_replied INTEGER NOT NULL DEFAULT 0;
