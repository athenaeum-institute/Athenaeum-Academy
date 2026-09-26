// ─────────────────────────────────────────────────────────────
// Supabase Service Class for Mock Exams
// Contains all database logic required for mock-exam.html
// ─────────────────────────────────────────────────────────────

class AthenaeumExamService {
  constructor() {
    this.client = window.supabaseClient;
  }

  async getStudentId() {
    const { data: { session } } = await this.client.auth.getSession();
    return session?.user?.id || null;
  }

  async getProfile() {
    const sid = await this.getStudentId();
    if (!sid) return null;
    const { data, error } = await this.client.from('profiles').select('xp').eq('id', sid).single();
    if (error) throw error;
    return data;
  }

  // Fetch all exams for courses the student is enrolled in
  async getAvailableExams() {
    const sid = await this.getStudentId();
    if (!sid) return [];

    // 1. Courses the student currently has access to (paid and not expired)
    const { data: enrollments } = await this.client.from('enrollments')
      .select('course_id, payment_status, expires_at')
      .eq('student_id', sid);
    const courseIds = (enrollments || []).filter(window.isEnrollmentActive).map(e => e.course_id);

    // 2. Fetch all published exams
    const { data: exams, error } = await this.client.from('exams')
      .select('*, courses(title)')
      .eq('is_published', true)
      .order('created_at', { ascending: false });
    
    if (error) throw error;

    // 3. Get best scores for these exams
    const { data: results } = await this.client.from('exam_results')
      .select('exam_id, percentage')
      .eq('student_id', sid);

    const bestScores = {};
    if (results) {
      results.forEach(r => {
        if (!bestScores[r.exam_id] || r.percentage > bestScores[r.exam_id]) {
          bestScores[r.exam_id] = r.percentage;
        }
      });
    }

    return exams.map(e => ({
      ...e,
      isEnrolled: courseIds.includes(e.course_id),
      bestScore: bestScores[e.id] || null
    }));
  }


  // Questions come from the server WITHOUT the correct answers, and only for
  // students with an active enrollment in the exam's course.
  async getExamDetails(examId) {
    const { data, error } = await this.client.rpc('get_exam_for_student', { p_exam_id: examId });
    if (error) throw error;
    return { exam: data?.exam, questions: data?.questions || [] };
  }

  // The server grades the answers, stores the result and awards XP, then returns
  // { score, total_marks, percentage, xp_awarded, correct: { questionId: 'A' } }.
  async submitExam(examId, answers, timeTaken) {
    const { data, error } = await this.client.rpc('submit_exam', {
      p_exam_id: examId,
      p_answers: answers,
      p_time_taken: timeTaken
    });
    if (error) throw error;
    return data;
  }
}

// Initialize on window
window.AthenaeumExam = new AthenaeumExamService();
