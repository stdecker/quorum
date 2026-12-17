// The teaching tools, one file per job in src/teaching. The rest of the app uses them through this file.
module.exports = {
  ...require('./teaching/common'),
  ...require('./teaching/syllabus'),
  ...require('./teaching/assignments'),
  ...require('./teaching/question_bank'),
  ...require('./teaching/exam_files'),
  ...require('./teaching/calibration'),
  ...require('./teaching/exam_grading'),
  ...require('./teaching/answer_audit'),
}
