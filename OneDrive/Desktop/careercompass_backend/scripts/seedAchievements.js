// ── scripts/seedAchievements.js ─────────────────────────────────────────────
require('dotenv').config();
const { query } = require('../models/db');

const achievements = [
  // Milestone achievements
  {
    badge_id: 'first_step',
    name: 'First Step',
    description: 'Complete your first roadmap task',
    icon: '🎯',
    category: 'milestone',
    xp_reward: 50,
    requirement_type: 'tasks_completed',
    requirement_value: 1,
    is_secret: false
  },
  {
    badge_id: 'ten_tasks',
    name: 'Getting Started',
    description: 'Complete 10 roadmap tasks',
    icon: '📈',
    category: 'milestone',
    xp_reward: 100,
    requirement_type: 'tasks_completed',
    requirement_value: 10,
    is_secret: false
  },
  {
    badge_id: 'fifty_tasks',
    name: 'Half Century',
    description: 'Complete 50 roadmap tasks',
    icon: '🚀',
    category: 'milestone',
    xp_reward: 250,
    requirement_type: 'tasks_completed',
    requirement_value: 50,
    is_secret: false
  },
  {
    badge_id: 'hundred_tasks',
    name: 'Century Maker',
    description: 'Complete 100 roadmap tasks',
    icon: '⭐',
    category: 'milestone',
    xp_reward: 500,
    requirement_type: 'tasks_completed',
    requirement_value: 100,
    is_secret: false
  },
  
  // Streak achievements
  {
    badge_id: 'three_day_streak',
    name: 'On Fire',
    description: 'Maintain a 3-day learning streak',
    icon: '🔥',
    category: 'streak',
    xp_reward: 75,
    requirement_type: 'streak',
    requirement_value: 3,
    is_secret: false
  },
  {
    badge_id: 'week_streak',
    name: 'Week Warrior',
    description: 'Maintain a 7-day learning streak',
    icon: '⚡',
    category: 'streak',
    xp_reward: 150,
    requirement_type: 'streak',
    requirement_value: 7,
    is_secret: false
  },
  {
    badge_id: 'month_streak',
    name: 'Monthly Master',
    description: 'Maintain a 30-day learning streak',
    icon: '👑',
    category: 'streak',
    xp_reward: 500,
    requirement_type: 'streak',
    requirement_value: 30,
    is_secret: false
  },
  
  // Skill achievements
  {
    badge_id: 'first_skill',
    name: 'Skill Seeker',
    description: 'Acquire your first skill',
    icon: '🎓',
    category: 'skill',
    xp_reward: 50,
    requirement_type: 'skills',
    requirement_value: 1,
    is_secret: false
  },
  {
    badge_id: 'five_skills',
    name: 'Skill Builder',
    description: 'Acquire 5 different skills',
    icon: '🛠️',
    category: 'skill',
    xp_reward: 150,
    requirement_type: 'skills',
    requirement_value: 5,
    is_secret: false
  },
  {
    badge_id: 'ten_skills',
    name: 'Skill Master',
    description: 'Acquire 10 different skills',
    icon: '🏆',
    category: 'skill',
    xp_reward: 300,
    requirement_type: 'skills',
    requirement_value: 10,
    is_secret: false
  },
  
  // Phase achievements
  {
    badge_id: 'first_phase',
    name: 'Phase Complete',
    description: 'Complete your first roadmap phase',
    icon: '📍',
    category: 'milestone',
    xp_reward: 100,
    requirement_type: 'phases_completed',
    requirement_value: 1,
    is_secret: false
  },
  {
    badge_id: 'three_phases',
    name: 'Making Progress',
    description: 'Complete 3 roadmap phases',
    icon: '📊',
    category: 'milestone',
    xp_reward: 200,
    requirement_type: 'phases_completed',
    requirement_value: 3,
    is_secret: false
  },
  {
    badge_id: 'all_phases',
    name: 'Roadmap Master',
    description: 'Complete all phases in your roadmap',
    icon: '🎓',
    category: 'milestone',
    xp_reward: 1000,
    requirement_type: 'phases_completed',
    requirement_value: 999, // This will be checked dynamically
    is_secret: false
  },
  
  // Secret achievements
  {
    badge_id: 'night_owl',
    name: 'Night Owl',
    description: 'Complete a task after midnight',
    icon: '🦉',
    category: 'milestone',
    xp_reward: 100,
    requirement_type: 'tasks_completed',
    requirement_value: 1,
    is_secret: true
  },
  {
    badge_id: 'early_bird',
    name: 'Early Bird',
    description: 'Complete a task before 6 AM',
    icon: '🐦',
    category: 'milestone',
    xp_reward: 100,
    requirement_type: 'tasks_completed',
    requirement_value: 1,
    is_secret: true
  }
];

async function seedAchievements() {
  try {
    console.log('🌱 Seeding achievements...');
    
    for (const achievement of achievements) {
      const result = await query(
        `INSERT INTO achievements (badge_id, name, description, icon, category, xp_reward, requirement_type, requirement_value, is_secret)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (badge_id) DO NOTHING
         RETURNING badge_id`,
        [
          achievement.badge_id,
          achievement.name,
          achievement.description,
          achievement.icon,
          achievement.category,
          achievement.xp_reward,
          achievement.requirement_type,
          achievement.requirement_value,
          achievement.is_secret
        ]
      );
      
      if (result.rows.length) {
        console.log(`✅ Added: ${achievement.name}`);
      } else {
        console.log(`⏭️  Skipped: ${achievement.name} (already exists)`);
      }
    }
    
    console.log('\n🎉 Achievement seeding complete!');
    process.exit(0);
  } catch (err) {
    console.error('❌ Error seeding achievements:', err);
    process.exit(1);
  }
}

seedAchievements();