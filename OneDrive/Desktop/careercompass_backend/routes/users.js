// ── routes/users.js ───────────────────────────────────────────────────────────
const router = require('express').Router();
const { query } = require('../models/db');
const { requireAuth } = require('../middleware/auth');
const { sendAchievementNotification } = require('../services/notificationService');

// GET /api/users/internships — filtered internships for current user
router.get('/internships', requireAuth, async (req, res, next) => {
  try {
    const userResult = await query(
      'SELECT education_level, branch_id, stream FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!userResult.rows.length) return res.status(404).json({ error: 'User not found' });

    const u = userResult.rows[0];
    const result = await query(`
      SELECT * FROM internships
      WHERE is_active = true
        AND is_verified = true
        AND is_paid_to_apply = false
        AND (streams = '[]'::jsonb OR streams @> $1::jsonb OR streams @> $2::jsonb)
      ORDER BY created_at DESC
    `, [
      JSON.stringify([u.education_level]),
      JSON.stringify([u.branch_id || u.stream || '']),
    ]);

    res.json(result.rows);
  } catch (err) {
    next(err);
  }
});

// GET /api/users/stats — dashboard stats for user
router.get('/stats', requireAuth, async (req, res, next) => {
  try {
    const [roadmaps, tests, posts] = await Promise.all([
      query('SELECT COUNT(*) FROM roadmaps WHERE user_id = $1 AND is_active = true', [req.user.id]),
      query('SELECT COUNT(*) FROM test_attempts WHERE user_id = $1', [req.user.id]),
      query('SELECT COUNT(*) FROM posts WHERE user_id = $1 AND is_active = true', [req.user.id]),
    ]);

    res.json({
      roadmapsGenerated: parseInt(roadmaps.rows[0].count),
      testsTaken: parseInt(tests.rows[0].count),
      postsCreated: parseInt(posts.rows[0].count),
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/account — soft delete
router.delete('/account', requireAuth, async (req, res, next) => {
  try {
    await query('UPDATE users SET is_active = false WHERE id = $1', [req.user.id]);
    res.json({ success: true, message: 'Account deactivated' });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/progress — Get user progress with gamification data
router.get('/progress', requireAuth, async (req, res, next) => {
  try {
    // Get or create user progress record
    let progressResult = await query(
      'SELECT * FROM user_progress WHERE user_id = $1',
      [req.user.id]
    );

    if (!progressResult.rows.length) {
      // Create new progress record
      progressResult = await query(
        `INSERT INTO user_progress (user_id, xp_points, level, current_streak, longest_streak, last_activity)
         VALUES ($1, 0, 1, 0, 0, NOW())
         RETURNING *`,
        [req.user.id]
      );
    }

    const progress = progressResult.rows[0];

    // Get user achievements
    const achievementsResult = await query(`
      SELECT a.*, ua.earned_at
      FROM achievements a
      INNER JOIN user_achievements ua ON a.id = ua.achievement_id
      WHERE ua.user_id = $1
      ORDER BY ua.earned_at DESC
    `, [req.user.id]);

    // Get available achievements not yet earned
    const availableResult = await query(`
      SELECT a.* FROM achievements a
      WHERE a.is_active = true
        AND a.id NOT IN (SELECT achievement_id FROM user_achievements WHERE user_id = $1)
      ORDER BY a.category, a.requirement_value
    `, [req.user.id]);

    // Calculate progress percentage for active roadmap
    const roadmapResult = await query(`
      SELECT r.id, r.phases
      FROM roadmaps r
      WHERE r.user_id = $1 AND r.is_active = true
      ORDER BY r.created_at DESC
      LIMIT 1
    `, [req.user.id]);

    let roadmapProgress = null;
    if (roadmapResult.rows.length) {
      const roadmap = roadmapResult.rows[0];
      const phases = roadmap.phases;
      const totalPhases = phases.length;
      const totalTasks = phases.reduce((sum, phase) => sum + (phase.tasks?.length || 0), 0);

      const completedResult = await query(`
        SELECT COUNT(*) as completed
        FROM roadmap_progress
        WHERE roadmap_id = $1 AND user_id = $2 AND is_complete = true
      `, [roadmap.id, req.user.id]);

      const completedTasks = parseInt(completedResult.rows[0].completed);
      const progressPercentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

      roadmapProgress = {
        roadmapId: roadmap.id,
        totalPhases,
        totalTasks,
        completedTasks,
        progressPercentage
      };
    }

    res.json({
      progress: {
        xpPoints: progress.xp_points,
        level: progress.level,
        currentStreak: progress.current_streak,
        longestStreak: progress.longest_streak,
        lastActivity: progress.last_activity,
        totalTasksCompleted: progress.total_tasks_completed,
        totalPhasesCompleted: progress.total_phases_completed,
        skillsAcquired: progress.skills_acquired,
        learningVelocity: progress.learning_velocity
      },
      achievements: achievementsResult.rows,
      availableAchievements: availableResult.rows,
      roadmapProgress
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/users/progress — Update user progress (task completion, etc.)
router.post('/progress', requireAuth, async (req, res, next) => {
  try {
    const { 
      roadmapId, 
      phaseIndex, 
      taskIndex, 
      isComplete, 
      skillAcquired, 
      xpEarned 
    } = req.body;

    // Get or create user progress record
    let progressResult = await query(
      'SELECT * FROM user_progress WHERE user_id = $1',
      [req.user.id]
    );

    if (!progressResult.rows.length) {
      progressResult = await query(
        `INSERT INTO user_progress (user_id, xp_points, level, current_streak, longest_streak, last_activity)
         VALUES ($1, 0, 1, 0, 0, NOW())
         RETURNING *`,
        [req.user.id]
      );
    }

    const progress = progressResult.rows[0];
    let xpToAdd = xpEarned || 10; // Default 10 XP per task
    let tasksCompleted = progress.total_tasks_completed;
    let phasesCompleted = progress.total_phases_completed;
    let skills = progress.skills_acquired || [];

    // Update roadmap progress if specified
    if (roadmapId && phaseIndex !== undefined) {
      if (isComplete) {
        // Check if already completed
        const existingProgress = await query(
          `SELECT * FROM roadmap_progress 
           WHERE roadmap_id = $1 AND user_id = $2 AND phase_index = $3 AND task_index = $4`,
          [roadmapId, req.user.id, phaseIndex, taskIndex]
        );

        if (!existingProgress.rows.length) {
          await query(
            `INSERT INTO roadmap_progress (roadmap_id, user_id, phase_index, task_index, is_complete, completed_at)
             VALUES ($1, $2, $3, $4, true, NOW())`,
            [roadmapId, req.user.id, phaseIndex, taskIndex]
          );
          tasksCompleted += 1;
        }
      } else {
        // Mark as incomplete
        await query(
          `UPDATE roadmap_progress 
           SET is_complete = false, completed_at = NULL
           WHERE roadmap_id = $1 AND user_id = $2 AND phase_index = $3 AND task_index = $4`,
          [roadmapId, req.user.id, phaseIndex, taskIndex]
        );
        tasksCompleted = Math.max(0, tasksCompleted - 1);
      }
    }

    // Add skill if provided
    if (skillAcquired && !skills.includes(skillAcquired)) {
      skills.push(skillAcquired);
      xpToAdd += 25; // Bonus XP for new skills
    }

    // Calculate streak
    const now = new Date();
    const lastActivity = progress.last_activity ? new Date(progress.last_activity) : null;
    let currentStreak = progress.current_streak;
    let longestStreak = progress.longest_streak;

    if (lastActivity) {
      const daysDiff = Math.floor((now - lastActivity) / (1000 * 60 * 60 * 24));
      if (daysDiff === 1) {
        // Consecutive day
        currentStreak += 1;
      } else if (daysDiff > 1) {
        // Streak broken
        currentStreak = 1;
      }
      // If daysDiff === 0, same day, keep streak
    } else {
      currentStreak = 1;
    }

    if (currentStreak > longestStreak) {
      longestStreak = currentStreak;
    }

    // Calculate level based on XP (level = floor(sqrt(xp / 100)) + 1)
    const newTotalXP = progress.xp_points + xpToAdd;
    const newLevel = Math.floor(Math.sqrt(newTotalXP / 100)) + 1;

    // Calculate learning velocity (tasks per day over last 7 days)
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const recentTasksResult = await query(
      `SELECT COUNT(*) as count FROM roadmap_progress
       WHERE user_id = $1 AND completed_at >= $2 AND is_complete = true`,
      [req.user.id, sevenDaysAgo]
    );
    const recentTasks = parseInt(recentTasksResult.rows[0].count);
    const learningVelocity = (recentTasks / 7).toFixed(2);

    // Update progress
    const updatedProgress = await query(
      `UPDATE user_progress
       SET xp_points = $1, level = $2, current_streak = $3, longest_streak = $4,
           total_tasks_completed = $5, skills_acquired = $6, last_activity = NOW(),
           learning_velocity = $7
       WHERE user_id = $8
       RETURNING *`,
      [newTotalXP, newLevel, currentStreak, longestStreak, tasksCompleted, skills, learningVelocity, req.user.id]
    );

    // Check for new achievements
    const newAchievements = await checkAchievements(req.user.id, {
      totalTasksCompleted: tasksCompleted,
      currentStreak,
      totalPhasesCompleted: phasesCompleted,
      skillsCount: skills.length
    });

    res.json({
      progress: {
        xpPoints: updatedProgress.rows[0].xp_points,
        level: updatedProgress.rows[0].level,
        currentStreak: updatedProgress.rows[0].current_streak,
        longestStreak: updatedProgress.rows[0].longest_streak,
        totalTasksCompleted: updatedProgress.rows[0].total_tasks_completed,
        skillsAcquired: updatedProgress.rows[0].skills_acquired,
        learningVelocity: updatedProgress.rows[0].learning_velocity,
        xpEarned: xpToAdd
      },
      newAchievements
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/notifications — Get user notifications
router.get('/notifications', requireAuth, async (req, res, next) => {
  try {
    const { unreadOnly } = req.query;
    
    let queryStr = `
      SELECT * FROM notifications
      WHERE user_id = $1
    `;
    
    const params = [req.user.id];
    
    if (unreadOnly === 'true') {
      queryStr += ' AND is_read = false';
    }
    
    queryStr += ' ORDER BY created_at DESC LIMIT 50';
    
    const result = await query(queryStr, params);
    
    // Get unread count
    const unreadCountResult = await query(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND is_read = false',
      [req.user.id]
    );
    
    res.json({
      notifications: result.rows,
      unreadCount: parseInt(unreadCountResult.rows[0].count)
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/notifications/:id — Mark notification as read
router.put('/notifications/:id', requireAuth, async (req, res, next) => {
  try {
    await query(
      'UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]
    );
    
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Helper function to check and award achievements
async function checkAchievements(userId, stats) {
  const achievements = [];
  
  // Get potential achievements
  const potentialAchievements = await query(`
    SELECT * FROM achievements
    WHERE is_active = true
      AND id NOT IN (SELECT achievement_id FROM user_achievements WHERE user_id = $1)
  `, [userId]);
  
  for (const achievement of potentialAchievements.rows) {
    let earned = false;
    
    switch (achievement.requirement_type) {
      case 'tasks_completed':
        earned = stats.totalTasksCompleted >= achievement.requirement_value;
        break;
      case 'phases_completed':
        earned = stats.totalPhasesCompleted >= achievement.requirement_value;
        break;
      case 'streak':
        earned = stats.currentStreak >= achievement.requirement_value;
        break;
      case 'skills':
        earned = stats.skillsCount >= achievement.requirement_value;
        break;
    }
    
    if (earned) {
      // Award achievement
      await query(
        `INSERT INTO user_achievements (user_id, achievement_id)
         VALUES ($1, $2)
         RETURNING *`,
        [userId, achievement.id]
      );
      
      // Send achievement notification
      await sendAchievementNotification(userId, achievement);
      
      achievements.push(achievement);
    }
  }
  
  return achievements;
}

module.exports = router;
