import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { getCurrentUser } from '../../lib/auth';
import { getStudentStats, getAssignmentsForStudent, getSubmissionsByStudent, getMaterialsForStudent } from '../../lib/database';
import { useNotifications } from '../../contexts/NotificationContext';
import { formatDueDate, handleError, showSuccess } from '../../lib/utils';
import { loadStudentDashboard } from '../../lib/dashboardUtils';
import { markOnlineAttendance, openOnlineLesson, ONLINE_LESSON_URL } from '../../lib/onlineLesson';
import Card from '../../components/Card';
import AnimatedCard from '../../components/AnimatedCard';
import FadeInView from '../../components/FadeInView';
import Button from '../../components/Button';
import LoadingSpinner from '../../components/LoadingSpinner';
import EmptyState from '../../components/EmptyState';
import DashboardErrorBoundary from '../../components/DashboardErrorBoundary';
import RoleProtection from '../../components/RoleProtection';
import { Colors } from '../../constants/Colors';
import { Spacing } from '../../constants/Styles';

export default function StudentDashboard() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isWide = width > 768;
  const { unreadCount } = useNotifications();
  const [user, setUser] = useState<any>(null);
  const [stats, setStats] = useState<any>({});
  const [assignments, setAssignments] = useState<any[]>([]);
  const [recentSubmissions, setRecentSubmissions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [joiningOnline, setJoiningOnline] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      // getCurrentUser is cached in-memory, so grabbing it up-front lets the
      // recent-submissions query run in parallel with the dashboard load
      // instead of waiting for it to finish first.
      const currentUser = await getCurrentUser();

      const [dashboardData, submissionsResult] = await Promise.all([
        loadStudentDashboard(),
        currentUser
          ? getSubmissionsByStudent(currentUser.id).catch((error) => {
              console.error('Failed to load submissions:', error);
              return { data: [] as any[] };
            })
          : Promise.resolve({ data: [] as any[] }),
      ]);

      if (dashboardData.error) {
        console.warn('Dashboard warning:', dashboardData.error);
      }

      setUser(dashboardData.user);
      setStats(dashboardData.stats || {});
      setAssignments(dashboardData.assignments || []);
      setRecentSubmissions(submissionsResult?.data?.slice(0, 3) || []);
    } catch (error) {
      console.error('Load data error:', error);
      handleError(error, 'Failed to load dashboard data');
      
      // Set safe fallback data
      setStats({});
      setAssignments([]);
      setRecentSubmissions([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
  };

  const handleJoinOnlineLesson = async () => {
    if (joiningOnline) return;
    setJoiningOnline(true);

    // Open the room first, synchronously, so the browser cannot treat it as a
    // popup and block it while the attendance request is in flight.
    openOnlineLesson(ONLINE_LESSON_URL).catch(() => {});

    try {
      const result = await markOnlineAttendance();
      if (!result.recorded) {
        showSuccess(result.message || 'No online lesson is open right now.');
      } else if (result.status === 'late') {
        showSuccess('You joined more than 40 minutes after the start, so you are marked late.');
      } else if (result.alreadyMarked) {
        showSuccess('You are already marked present today');
      } else {
        showSuccess('You are marked present for today');
      }
    } catch (error) {
      handleError(error, 'Could not mark your attendance');
    } finally {
      setJoiningOnline(false);
    }
  };

  if (loading) {
    return <LoadingSpinner />;
  }

  return (
    <DashboardErrorBoundary>
      <SafeAreaView style={styles.container}>
      <ScrollView 
        style={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {/* Welcome Header */}
        <FadeInView style={styles.header}>
          <View style={styles.headerContent}>
            <View>
              <Text style={styles.welcomeText}>Welcome back,</Text>
              <Text style={styles.userName}>{user?.name}</Text>
            </View>
          </View>
        </FadeInView>

        {/* Stats Grid */}
        <View style={[styles.statsContainer, isWide && styles.statsContainerWide]}>
          <TouchableOpacity
            style={[styles.statCardTouchable, isWide && styles.statCardWide]}
            onPress={() => router.push('/student-materials')}
            activeOpacity={0.8}
          >
            <AnimatedCard style={styles.statCard} delay={100}>
              <View style={[styles.statIcon, { backgroundColor: Colors.info + '20' }]}>
                <Ionicons name="folder" size={24} color={Colors.info} />
              </View>
              <Text style={styles.statValue}>{stats.totalMaterials || 0}</Text>
              <Text style={styles.statLabel}>Materials</Text>
            </AnimatedCard>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.statCardTouchable, isWide && styles.statCardWide]}
            onPress={() => router.push('/student-assignment-list')}
            activeOpacity={0.8}
          >
            <AnimatedCard style={styles.statCard} delay={200}>
              <View style={[styles.statIcon, { backgroundColor: Colors.warning + '20' }]}>
                <Ionicons name="document-text" size={24} color={Colors.warning} />
              </View>
              <Text style={styles.statValue}>{stats.totalAssignments || 0}</Text>
              <Text style={styles.statLabel}>Assignments</Text>
            </AnimatedCard>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.statCardTouchable, isWide && styles.statCardWide]}
            onPress={() => router.push('/student-assignment-list')}
            activeOpacity={0.8}
          >
            <AnimatedCard style={styles.statCard} delay={300}>
              <View style={[styles.statIcon, { backgroundColor: Colors.success + '20' }]}>
                <Ionicons name="checkmark-circle" size={24} color={Colors.success} />
              </View>
              <Text style={styles.statValue}>{stats.submittedCount || 0}</Text>
              <Text style={styles.statLabel}>Submitted</Text>
            </AnimatedCard>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.statCardTouchable, isWide && styles.statCardWide]}
            onPress={() => router.push('/student-grades')}
            activeOpacity={0.8}
          >
            <AnimatedCard style={styles.statCard} delay={400}>
              <View style={[styles.statIcon, { backgroundColor: Colors.primary + '20' }]}>
                <Ionicons name="trophy" size={24} color={Colors.primary} />
              </View>
              <Text style={styles.statValue}>
                {stats.avgTestGrade != null ? `${stats.avgTestGrade}%` : '—'}
              </Text>
              <Text style={styles.statLabel}>Avg Grade</Text>
            </AnimatedCard>
          </TouchableOpacity>
        </View>

        {/* Quick Actions */}
        <AnimatedCard style={styles.actionsCard} delay={500}>
          <Text style={styles.sectionTitle}>Quick Actions</Text>
          <View style={styles.actionsGrid}>
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/student-assignment-list')}
            >
              <Ionicons name="document-text" size={24} color={Colors.primary} />
              <Text style={styles.actionText}>Assignments</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/student-materials')}
            >
              <Ionicons name="folder" size={24} color={Colors.info} />
              <Text style={styles.actionText}>Materials</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/student-grades')}
            >
              <Ionicons name="trophy" size={24} color={Colors.success} />
              <Text style={styles.actionText}>Grades</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/recordings')}
            >
              <Ionicons name="play-circle" size={24} color={Colors.warning} />
              <Text style={styles.actionText}>Videos</Text>
            </TouchableOpacity>
            
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/notes')}
            >
              <Ionicons name="document-text-outline" size={24} color="#9C27B0" />
              <Text style={styles.actionText}>Teacher Notes</Text>
            </TouchableOpacity>
            
            <TouchableOpacity 
              style={styles.actionButton}
              onPress={() => router.push('/notifications')}
            >
              <Ionicons name="mail-outline" size={24} color="#FF5722" />
              <Text style={styles.actionText}>Inbox</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionButton, styles.onlineLessonButton, joiningOnline && styles.onlineLessonButtonDisabled]}
              onPress={handleJoinOnlineLesson}
              disabled={joiningOnline}
            >
              <Ionicons name="videocam" size={24} color={Colors.primary} />
              <Text style={styles.actionText}>Join Online Lesson</Text>
            </TouchableOpacity>
          </View>
        </AnimatedCard>

        {/* Upcoming Assignments */}
        <AnimatedCard style={styles.assignmentsCard} delay={500}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Upcoming Assignments</Text>
            <TouchableOpacity onPress={() => router.push('/student-assignment-list')}>
              <Text style={styles.seeAllText}>See All</Text>
            </TouchableOpacity>
          </View>
          
          {assignments.length === 0 ? (
            <EmptyState
              icon="document-text"
              message="All caught up! Check back later for new assignments."
            />
          ) : (
            assignments.map((assignment) => (
              <View key={assignment.id} style={styles.assignmentItem}>
                <View style={styles.assignmentInfo}>
                  <Text style={styles.assignmentTitle}>{assignment.title}</Text>
                  <Text style={styles.assignmentClass}>{assignment.class?.name}</Text>
                  <Text style={styles.assignmentDue}>
                    {assignment.due_date ? formatDueDate(assignment.due_date) : 'No due date'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.submitButton}
                  onPress={() => router.push(`/submit-assignment?assignmentId=${assignment.id}`)}
                >
                  <Text style={styles.submitButtonText}>Submit</Text>
                </TouchableOpacity>
              </View>
            ))
          )}
        </AnimatedCard>

        {/* Recent Submissions */}
        <AnimatedCard style={styles.submissionsCard} delay={600}>
          <Text style={styles.sectionTitle}>Recent Submissions</Text>
          
          {recentSubmissions.length === 0 ? (
            <EmptyState
              icon="document"
              message="Your submitted assignments will appear here."
            />
          ) : (
            recentSubmissions.map((submission) => (
              <View key={submission.id} style={styles.submissionItem}>
                <View style={styles.submissionInfo}>
                  <Text style={styles.submissionTitle}>{submission.assignment?.title}</Text>
                  <Text style={styles.submissionDate}>
                    Submitted {new Date(submission.submitted_at).toLocaleDateString()}
                  </Text>
                </View>
                <View style={styles.submissionStatus}>
                  <Text style={styles.submittedText}>Submitted</Text>
                </View>
              </View>
            ))
          )}
        </AnimatedCard>
      </ScrollView>
    </SafeAreaView>
    </DashboardErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  content: {
    flex: 1,
  },
  header: {
    padding: Spacing.lg,
    backgroundColor: Colors.card.background,
  },
  headerContent: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  welcomeText: {
    fontSize: 16,
    color: Colors.text.secondary,
  },
  userName: {
    fontSize: 24,
    fontWeight: 'bold',
    color: Colors.text.primary,
  },
  notificationButton: {
    position: 'relative',
    padding: Spacing.sm,
  },
  badge: {
    position: 'absolute',
    top: 0,
    right: 0,
    backgroundColor: Colors.error,
    borderRadius: 10,
    minWidth: 18,
    height: 18,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  badgeText: {
    color: Colors.text.inverse,
    fontSize: 10,
    fontWeight: 'bold',
  },
  statsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.md,
    gap: Spacing.md,
  },
  statsContainerWide: {
    flexWrap: 'nowrap',
    justifyContent: 'space-between',
  },
  statCardTouchable: {
    width: '47%',
  },
  statCardWide: {
    width: '23%',
    flex: 1,
    maxWidth: 250,
  },
  statCard: {
    alignItems: 'center',
    padding: Spacing.xl,
    width: '100%',
  },
  statIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  statValue: {
    fontSize: 28,
    fontWeight: 'bold',
    color: Colors.text.primary,
  },
  statLabel: {
    fontSize: 12,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  actionsCard: {
    margin: Spacing.lg,
    marginTop: 0,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.text.primary,
    marginBottom: Spacing.lg,
  },
  actionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.md,
  },
  actionButton: {
    width: '47%',
    alignItems: 'center',
    padding: Spacing.lg,
    backgroundColor: Colors.background,
    borderRadius: 12,
  },
  actionText: {
    fontSize: 14,
    color: Colors.text.primary,
    marginTop: Spacing.sm,
    fontWeight: '500',
  },
  onlineLessonButton: {
    width: '100%',
  },
  onlineLessonButtonDisabled: {
    opacity: 0.6,
  },
  assignmentsCard: {
    margin: Spacing.lg,
    marginTop: 0,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.lg,
  },
  seeAllText: {
    fontSize: 14,
    color: Colors.primary,
    fontWeight: '500',
  },
  assignmentItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border.light,
  },
  assignmentInfo: {
    flex: 1,
  },
  assignmentTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  assignmentClass: {
    fontSize: 14,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  assignmentDue: {
    fontSize: 12,
    color: Colors.warning,
    marginTop: 2,
  },
  submitButton: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    backgroundColor: Colors.primary,
    borderRadius: 8,
  },
  submitButtonText: {
    fontSize: 12,
    color: Colors.text.inverse,
    fontWeight: '600',
  },
  submissionsCard: {
    margin: Spacing.lg,
    marginTop: 0,
    marginBottom: Spacing.xl,
  },
  submissionItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border.light,
  },
  submissionInfo: {
    flex: 1,
  },
  submissionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  submissionDate: {
    fontSize: 12,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  submissionStatus: {
    alignItems: 'flex-end',
  },
  pendingText: {
    fontSize: 14,
    color: Colors.warning,
    fontWeight: '500',
  },
  submittedText: {
    fontSize: 14,
    color: Colors.success,
    fontWeight: '500',
  },
});