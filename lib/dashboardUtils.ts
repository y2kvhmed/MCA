import { getCurrentUser } from './auth';
import { getTeacherSchoolStats, getStudentStats, getAdminStats, getAssignmentsByTeacherSchools, getAssignmentsForStudent } from './database';

export interface DashboardData {
  user: any;
  stats: any;
  assignments?: any[];
  recentTests?: any[];
  error?: string;
}

export async function loadTeacherDashboard(): Promise<DashboardData> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { user: null, stats: {}, error: 'No user found' };
    }

    if (user.role !== 'teacher') {
      return { user, stats: {}, error: 'User is not a teacher' };
    }

    // Import supabase for direct queries
    const { supabase } = await import('./supabase');
    const { getTeacherSchoolIds } = await import('./database');

    // These three are independent — run them together so the dashboard waits
    // once instead of three times in a row.
    const [assignmentsRes, schoolStatsRes, schoolIdsRes] = await Promise.all([
      getAssignmentsByTeacherSchools(user.id).catch((error) => {
        console.error('Failed to load assignments:', error);
        return { data: [] as any[] };
      }),
      getTeacherSchoolStats(user.id).catch((error) => {
        console.error('Failed to load teacher school stats:', error);
        return null;
      }),
      getTeacherSchoolIds(user.id).catch(() => [] as string[]),
    ]);

    // Load all school-wide assignments for the teacher (same source as the
    // "School Assignments" screen so the dashboard count always matches it).
    const allAssignments: any[] = assignmentsRes?.data || [];

    // Stats are scoped to every school the teacher is assigned to, so the
    // Students / Materials cards reflect their schools instead of only their
    // primary school_id (which is often null for multi-school teachers).
    let stats = { totalStudents: 0, totalTeachers: 0, myAssignments: allAssignments.length, materialsSent: 0, totalTests: 0 };
    if (schoolStatsRes) {
      stats = { ...schoolStatsRes, myAssignments: allAssignments.length };
    }

    const assignments = allAssignments.slice(0, 3);

    // Load recent tests (only if SQL has been run). This one needs the school
    // ids, so it runs after the batch above.
    let recentTests: any[] = [];
    try {
      const schoolIds = schoolIdsRes || [];
      if (schoolIds.length > 0) {
        const { data: testsData } = await supabase
          .from('tests')
          .select('*')
          .in('school_id', schoolIds)
          .order('test_date', { ascending: false })
          .limit(3);
        recentTests = testsData || [];
      }
    } catch (error) {
      // Fail silently if table doesn't exist yet
    }

    return { user, stats, assignments, recentTests };
  } catch (error) {
    console.error('Teacher dashboard error:', error);
    return { 
      user: null, 
      stats: {}, 
      error: error instanceof Error ? error.message : 'Unknown error' 
    };
  }
}

export async function loadStudentDashboard(): Promise<DashboardData> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { user: null, stats: {}, error: 'No user found' };
    }

    if (user.role !== 'student') {
      return { user, stats: {}, error: 'User is not a student' };
    }

    // Import supabase for direct queries
    const { supabase } = await import('./supabase');

    // Everything below is independent, so fire it all at once. Previously these
    // ran one after another (6 sequential round-trips) which is the main reason
    // the student dashboard felt slow to load.
    const [
      materialsRes,
      assignmentsCountRes,
      submissionsRes,
      testRowsRes,
      assignmentsDataRes,
      testsDataRes,
    ] = await Promise.all([
      user.school_id
        ? supabase
            .from('study_materials')
            .select('id', { count: 'exact', head: true })
            .eq('school_id', user.school_id)
        : Promise.resolve({ count: 0 } as any),
      user.school_id
        ? supabase
            .from('assignments')
            .select('id', { count: 'exact', head: true })
            .eq('school_id', user.school_id)
        : Promise.resolve({ count: 0 } as any),
      supabase
        .from('submissions')
        .select('id', { count: 'exact', head: true })
        .eq('student_id', user.id),
      supabase
        .from('student_test_results')
        .select('score, max_score, percentage')
        .eq('student_id', user.id),
      getAssignmentsForStudent(user.id, user.school_id ?? null).catch((error) => {
        console.error('Failed to load assignments:', error);
        return { data: [] as any[] };
      }),
      supabase
        .from('student_test_results')
        .select('*')
        .eq('student_id', user.id)
        .order('test_date', { ascending: false })
        .limit(3),
    ]);

    // Get materials count for student's school
    const totalMaterials = materialsRes?.count || 0;

    // Get assignments count for student's school
    const totalAssignments = assignmentsCountRes?.count || 0;

    // Count submissions
    const submittedCount = submissionsRes?.count || 0;

    // Average test grade (%) across all of the student's recorded tests
    let avgTestGrade = 0;
    const testRows = testRowsRes?.data;
    if (testRows && testRows.length > 0) {
      const pcts = testRows
        .map((t: any) => {
          if (t.percentage !== null && t.percentage !== undefined) return Number(t.percentage);
          const max = Number(t.max_score) || 0;
          return max > 0 ? ((Number(t.score) || 0) / max) * 100 : 0;
        })
        .filter((n: number) => !isNaN(n));
      if (pcts.length > 0) {
        avgTestGrade = Math.round(pcts.reduce((a: number, b: number) => a + b, 0) / pcts.length);
      }
    }

    const stats = { totalMaterials, totalAssignments, submittedCount, avgTestGrade };

    // Load assignments with fallback
    let assignments: any[] = [];
    const assignmentsData = assignmentsDataRes?.data;
    if (assignmentsData) {
      assignments = assignmentsData
        .filter(a => !a.submissions || a.submissions.length === 0)
        .slice(0, 5);
    }

    // Load recent test results
    const recentTests = testsDataRes?.data || [];

    return { user, stats, assignments, recentTests };
  } catch (error) {
    console.error('Student dashboard error:', error);
    return { 
      user: null, 
      stats: {}, 
      error: error instanceof Error ? error.message : 'Unknown error' 
    };
  }
}

export async function loadAdminDashboard(): Promise<DashboardData> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { user: null, stats: {}, error: 'No user found' };
    }

    if (user.role !== 'admin') {
      return { user, stats: {}, error: 'User is not an admin' };
    }

    // Load stats with fallback
    let stats = { totalSchools: 0, totalUsers: 0, totalAssignments: 0, activeStudents: 0 };
    try {
      stats = await getAdminStats();
    } catch (error) {
      console.error('Failed to load admin stats:', error);
    }

    return { user, stats };
  } catch (error) {
    console.error('Admin dashboard error:', error);
    return { 
      user: null, 
      stats: {}, 
      error: error instanceof Error ? error.message : 'Unknown error' 
    };
  }
}

export function handleDashboardError(error: any, context: string) {
  console.error(`Dashboard error in ${context}:`, error);
  
  // Return safe fallback data
  return {
    user: null,
    stats: {},
    assignments: [],
    error: error instanceof Error ? error.message : 'Something went wrong loading the dashboard'
  };
}