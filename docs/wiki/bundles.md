# Sharing teams (.memexteam)

A `.memexteam` file packs a team with the agents and skills it uses, so someone else can install it in their Memex.

## Exporting

Open **Agents > Teams**, choose the team and click **Export .memexteam**. The file contains:

- the team and your versions of its agents,
- the skills attached to those agents,
- a manifest listing every file with a checksum, and the modules the team needs.

It doesn't contain API keys, lessons, memories or your project files.

## Importing

1. In **Agents > Teams**, under **Import a team (.memexteam)**, pick the file.
2. Memex shows a **preview**: the team, its agents, which modules it needs (and whether you have them), and the skills it brings.
3. Skills are instructions and code that agents will use, so a bundle with skills needs your approval: tick the box to approve them, then **Approve skills and import**. A bundle without skills just has **Import**.

The imported team and agents become your own versions, which you can edit like any others. A file whose contents don't match its manifest is refused.
