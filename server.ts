import express from 'express';
import { createServer as createViteServer } from 'vite';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, 'teams.db');
const db = new Database(dbPath);

// Initialize database
db.exec(`
  CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    captain TEXT NOT NULL,
    contact TEXT NOT NULL,
    status TEXT DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
    group_name TEXT, -- 'A', 'B', 'C', 'D'
    photo_url TEXT,
    earnings TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    team1 TEXT NOT NULL,
    team2 TEXT NOT NULL,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    stage TEXT NOT NULL, -- 'poule', 'qualification', 'quarter', 'semi', 'final'
    status TEXT DEFAULT 'scheduled', -- 'scheduled', 'finished'
    score1 INTEGER DEFAULT 0,
    score2 INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id INTEGER NOT NULL,
    user_name TEXT NOT NULL,
    user_phone TEXT NOT NULL,
    prediction TEXT NOT NULL, -- 'team1', 'team2', 'draw'
    is_winner BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(match_id) REFERENCES matches(id)
  );
`);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  
  // --- TEAMS ---

  // Register a new team
  app.post('/api/teams', (req, res) => {
    try {
      const { name, captain, contact } = req.body;
      if (!name || !captain || !contact) {
        return res.status(400).json({ error: 'Missing required fields' });
      }
      
      const stmt = db.prepare('INSERT INTO teams (name, captain, contact) VALUES (?, ?, ?)');
      const info = stmt.run(name, captain, contact);
      
      res.json({ id: info.lastInsertRowid, message: 'Team registered successfully' });
    } catch (error) {
      console.error('Error registering team:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Get approved teams (public)
  app.get('/api/teams', (req, res) => {
    try {
      const stmt = db.prepare("SELECT * FROM teams WHERE status = 'approved' ORDER BY name ASC");
      const teams = stmt.all();
      res.json(teams);
    } catch (error) {
      console.error('Error fetching teams:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Admin: Get all teams
  app.get('/api/admin/teams', (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (authHeader !== 'Bearer admin-secret-password') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const stmt = db.prepare('SELECT * FROM teams ORDER BY created_at DESC');
      const teams = stmt.all();
      res.json(teams);
    } catch (error) {
      console.error('Error fetching admin teams:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Admin: Update team status and details
  app.patch('/api/admin/teams/:id', (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (authHeader !== 'Bearer admin-secret-password') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const { status, group_name, photo_url, earnings } = req.body;
      const { id } = req.params;

      // Build dynamic update query
      const updates = [];
      const values = [];

      if (status) {
        if (!['approved', 'rejected', 'pending'].includes(status)) {
          return res.status(400).json({ error: 'Invalid status' });
        }
        updates.push('status = ?');
        values.push(status);
      }
      if (group_name !== undefined) {
        updates.push('group_name = ?');
        values.push(group_name);
      }
      if (photo_url !== undefined) {
        updates.push('photo_url = ?');
        values.push(photo_url);
      }
      if (earnings !== undefined) {
        updates.push('earnings = ?');
        values.push(earnings);
      }

      if (updates.length === 0) {
        return res.status(400).json({ error: 'No updates provided' });
      }

      values.push(id);
      const query = `UPDATE teams SET ${updates.join(', ')} WHERE id = ?`;
      
      const stmt = db.prepare(query);
      const info = stmt.run(...values);

      if (info.changes === 0) {
        return res.status(404).json({ error: 'Team not found' });
      }

      res.json({ message: 'Team updated successfully' });
    } catch (error) {
      console.error('Error updating team:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // --- MATCHES ---

  // Get all matches (public)
  app.get('/api/matches', (req, res) => {
    try {
      const stmt = db.prepare('SELECT * FROM matches ORDER BY date ASC, time ASC');
      const matches = stmt.all();
      res.json(matches);
    } catch (error) {
      console.error('Error fetching matches:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Admin: Create match
  app.post('/api/admin/matches', (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (authHeader !== 'Bearer admin-secret-password') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const { team1, team2, date, time, stage } = req.body;
      const stmt = db.prepare('INSERT INTO matches (team1, team2, date, time, stage) VALUES (?, ?, ?, ?, ?)');
      const info = stmt.run(team1, team2, date, time, stage);
      
      res.json({ id: info.lastInsertRowid, message: 'Match created' });
    } catch (error) {
      console.error('Error creating match:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Admin: Update match result
  app.patch('/api/admin/matches/:id', (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (authHeader !== 'Bearer admin-secret-password') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const { score1, score2, status } = req.body;
      const { id } = req.params;

      const stmt = db.prepare('UPDATE matches SET score1 = ?, score2 = ?, status = ? WHERE id = ?');
      stmt.run(score1, score2, status, id);

      // If match finished, calculate winners
      if (status === 'finished') {
        // Reset previous winners for this match
        db.prepare('UPDATE predictions SET is_winner = 0 WHERE match_id = ?').run(id);

        let winningPrediction = 'draw';
        if (score1 > score2) winningPrediction = 'team1';
        if (score2 > score1) winningPrediction = 'team2';

        // Find the FIRST correct prediction
        const winnerStmt = db.prepare(`
          SELECT id FROM predictions 
          WHERE match_id = ? AND prediction = ? 
          ORDER BY created_at ASC 
          LIMIT 1
        `);
        const winner = winnerStmt.get(id, winningPrediction) as { id: number } | undefined;

        if (winner) {
          db.prepare('UPDATE predictions SET is_winner = 1 WHERE id = ?').run(winner.id);
        }
      }

      res.json({ message: 'Match updated' });
    } catch (error) {
      console.error('Error updating match:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // --- PREDICTIONS ---

  // Submit prediction
  app.post('/api/predictions', (req, res) => {
    try {
      const { match_id, user_name, user_phone, prediction } = req.body;
      if (!match_id || !user_name || !user_phone || !prediction) {
        return res.status(400).json({ error: 'Missing fields' });
      }

      const stmt = db.prepare('INSERT INTO predictions (match_id, user_name, user_phone, prediction) VALUES (?, ?, ?, ?)');
      stmt.run(match_id, user_name, user_phone, prediction);
      
      res.json({ message: 'Prediction submitted' });
    } catch (error) {
      console.error('Error submitting prediction:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Admin: Get all predictions
  app.get('/api/admin/predictions', (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (authHeader !== 'Bearer admin-secret-password') {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const stmt = db.prepare(`
        SELECT p.*, m.team1, m.team2, m.score1, m.score2, m.status as match_status
        FROM predictions p
        JOIN matches m ON p.match_id = m.id
        ORDER BY p.created_at DESC
      `);
      const predictions = stmt.all();
      res.json(predictions);
    } catch (error) {
      console.error('Error fetching predictions:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Serve static files in production
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
