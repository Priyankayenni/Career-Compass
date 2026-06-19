// ── services/notificationService.js ─────────────────────────────────────────────
const { query } = require('../models/db');
const cron = require('node-cron');

/**
 * Check for users who need progress reminders and send notifications
 * Runs daily at 9 AM IST
 */
async function sendDailyReminders() {
  try {
    console.log('🔔 Checking for users who need progress reminders...');
    
    // Find users who haven't completed a task in the last 2 days
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    
    const inactiveUsers = await query(`
      SELECT u.id, u.name, u.email, up.last_activity, up.current_streak
      FROM users u
      LEFT JOIN user_progress up ON u.id = up.user_id
      WHERE u.is_active = true
        AND u.notifications = true
        AND (up.last_activity IS NULL OR up.last_activity < $1)
    `, [twoDaysAgo]);
    
    let remindersSent = 0;
    
    for (const user of inactiveUsers.rows) {
      // Check if they already have an unread reminder notification
      const recentReminder = await query(`
        SELECT id FROM notifications
        WHERE user_id = $1
          AND type = 'reminder'
          AND is_read = false
          AND created_at > NOW() - INTERVAL '24 hours'
      `, [user.id]);
      
      if (recentReminder.rows.length === 0) {
        let message = 'You haven\'t completed any roadmap tasks recently. ';
        
        if (user.current_streak > 0) {
          message += `Don't lose your ${user.current_streak}-day streak! Keep learning to maintain your progress.`;
        } else {
          message += 'Get back on track with your career roadmap today!';
        }
        
        await query(`
          INSERT INTO notifications (user_id, type, title, message, action_url)
          VALUES ($1, 'reminder', '🎯 Continue Your Learning Journey', $2, '/roadmap')
        `, [user.id, message]);
        
        remindersSent++;
        console.log(`📧 Reminder sent to: ${user.email}`);
      }
    }
    
    console.log(`✅ Daily reminders complete: ${remindersSent} reminders sent`);
    return remindersSent;
  } catch (err) {
    console.error('❌ Error sending daily reminders:', err);
    throw err;
  }
}

/**
 * Send weekly progress summaries to active users
 * Runs every Sunday at 6 PM IST
 */
async function sendWeeklyProgressSummaries() {
  try {
    console.log('📊 Sending weekly progress summaries...');
    
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    
    const activeUsers = await query(`
      SELECT u.id, u.name, 
             COALESCE(up.xp_points, 0) as xp_points,
             COALESCE(up.level, 1) as level,
             COALESCE(up.current_streak, 0) as current_streak,
             COALESCE(up.total_tasks_completed, 0) as total_tasks_completed,
             COALESCE(up.learning_velocity, 0) as learning_velocity
      FROM users u
      LEFT JOIN user_progress up ON u.id = up.user_id
      WHERE u.is_active = true
        AND u.notifications = true
        AND (up.last_activity IS NULL OR up.last_activity > $1)
    `, [oneWeekAgo]);
    
    let summariesSent = 0;
    
    for (const user of activeUsers.rows) {
      const weeklyTasksResult = await query(`
        SELECT COUNT(*) as count
        FROM roadmap_progress
        WHERE user_id = $1
          AND completed_at >= $2
          AND is_complete = true
      `, [user.id, oneWeekAgo]);
      
      const weeklyTasks = parseInt(weeklyTasksResult.rows[0].count);
      
      const newAchievementsResult = await query(`
        SELECT COUNT(*) as count
        FROM user_achievements
        WHERE user_id = $1
          AND earned_at >= $2
      `, [user.id, oneWeekAgo]);
      
      const newAchievements = parseInt(newAchievementsResult.rows[0].count);
      
      let message = `This week you completed ${weeklyTasks} tasks. `;
      message += `You're currently level ${user.level} with ${user.xp_points} XP. `;
      
      if (newAchievements > 0) {
        message += `🎉 You earned ${newAchievements} new achievement${newAchievements > 1 ? 's' : ''}!`;
      } else if (weeklyTasks > 0) {
        message += `Keep up the great work!`;
      } else {
        message += `Time to get back on track!`;
      }
      
      await query(`
        INSERT INTO notifications (user_id, type, title, message, action_url)
        VALUES ($1, 'progress', '📈 Your Weekly Progress Summary', $2, '/dashboard')
      `, [user.id, message]);
      
      summariesSent++;
    }
    
    console.log(`✅ Weekly summaries complete: ${summariesSent} summaries sent`);
    return summariesSent;
  } catch (err) {
    console.error('❌ Error sending weekly summaries:', err);
    throw err;
  }
}

/**
 * Send achievement notification when user earns a new badge
 */
async function sendAchievementNotification(userId, achievement) {
  try {
    await query(`
      INSERT INTO notifications (user_id, type, title, message, action_url)
      VALUES ($1, 'achievement', $2, $3, '/dashboard')
    `, [userId, `🏆 Achievement Unlocked: ${achievement.name}`, achievement.description]);
    
    console.log(`🎖️ Achievement notification sent for: ${achievement.name}`);
  } catch (err) {
    console.error('❌ Error sending achievement notification:', err);
    throw err;
  }
}

/**
 * Start the notification cron jobs
 */
function startNotificationCrons() {
  if (process.env.NOTIFICATIONS_ENABLED !== 'true') {
    console.log('🔔 Notifications disabled - set NOTIFICATIONS_ENABLED=true to enable');
    return;
  }
  
  // Daily reminders at 9 AM IST (3:30 AM UTC)
  cron.schedule('30 3 * * *', () => {
    sendDailyReminders();
  });
  
  // Weekly progress summaries on Sunday at 6 PM IST (12:30 PM UTC)
  cron.schedule('30 12 * * 0', () => {
    sendWeeklyProgressSummaries();
  });
  
  console.log('🕐 Notification cron jobs started');
}

module.exports = {
  sendDailyReminders,
  sendWeeklyProgressSummaries,
  sendAchievementNotification,
  startNotificationCrons
};