import type {
  Activity,
  AttendanceLog,
  Schedule,
  ScheduleOverride,
  Student,
  UserProfile,
} from '../types';
import { deriveDefaultPinWali } from '../utils/attendanceUtils';
import { getLocalDateString } from '../utils/dateUtils';
import { createDemoProofDataUrl } from '../utils/photoUtils';

interface TeacherAssignment {
  uid: string;
  nama: string;
  email: string;
  kelompok: string;
  role?: 'admin' | 'guru';
}

const TEACHER_ASSIGNMENTS: TeacherAssignment[] = [
  { uid: 'guru-1', nama: 'M. Farkhan Abdulloh', email: 'farkhan@pesantren.id', kelompok: 'Kelompok 1' },
  { uid: 'guru-2', nama: 'M. Danial Badarul', email: 'danial@pesantren.id', kelompok: 'Kelompok 2' },
  { uid: 'guru-3', nama: 'Erza Ferdiansyah', email: 'erza@pesantren.id', kelompok: 'Kelompok 3' },
  { uid: 'guru-4', nama: 'M. Maljaul Fudhola', email: 'maljaul@pesantren.id', kelompok: 'Kelompok 4' },
  { uid: 'guru-5', nama: 'Anang Kurniawan', email: 'anang@pesantren.id', kelompok: 'Kelompok 5' },
  { uid: 'guru-6', nama: 'Zizikri Sahana', email: 'zizikri@pesantren.id', kelompok: 'Kelompok 6' },
  { uid: 'guru-7', nama: 'Ahzarun Ni’am', email: 'ahzarun@pesantren.id', kelompok: 'Kelompok 7' },
  { uid: 'guru-8', nama: 'Nurul Hafidz', email: 'nurulhafidz@pesantren.id', kelompok: 'Kelompok 8' },
  { uid: 'guru-9', nama: 'A. Ali Murtadlo', email: 'alimurtadlo@pesantren.id', kelompok: 'Kelompok 9' },
  { uid: 'guru-10', nama: 'M. Dahlan Firdaus', email: 'dahlanefde@gmail.com', kelompok: 'Kelompok 10', role: 'admin' },
  { uid: 'guru-11', nama: 'Aditya Citra P.', email: 'aditya@pesantren.id', kelompok: 'Kelompok 11' },
  { uid: 'guru-12', nama: 'M. Misbahul Munir', email: 'misbahul@pesantren.id', kelompok: 'Kelompok 12' },
];

export const SEED_USERS: UserProfile[] = [
  ...TEACHER_ASSIGNMENTS.map((t): UserProfile => ({
    uid: t.uid,
    nama: t.nama,
    email: t.email,
    role: t.role || 'guru',
    unit: 'putra',
    status_aktif: true,
  })),
];

// 121 santri bawaan dari template CSV (tanpa data kehadiran / persentase kedisiplinan)
const RAW_SEED_STUDENTS: Student[] = [
  { id: 's-001', nis: '001', nama: 'Azka Abidzar Pranaja', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-002', nis: '002', nama: 'Ahmad Faiz Musyafa', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-003', nis: '003', nama: 'Ahmad Zulfa Karim', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-004', nis: '004', nama: 'Abid Aqila Pranaja', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-005', nis: '005', nama: 'Abdillah Khoirul Azam', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-006', nis: '006', nama: 'Adven Abi Marta Yoga', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-007', nis: '007', nama: 'Balya Syahdan', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-008', nis: '008', nama: 'Fadil Gustian Yusuf', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-009', nis: '009', nama: 'M. Aprilian Fatir', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-010', nis: '010', nama: 'Fairel Abriano Azka', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 1', unit: 'putra', status_aktif: true },
  { id: 's-011', nis: '011', nama: 'Ferdi Pratama', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-012', nis: '012', nama: 'Faiz Ditra Ananta', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-013', nis: '013', nama: 'Gibran Sakhi Arifin', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-014', nis: '014', nama: 'M. Abdillah Fakhri', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-015', nis: '015', nama: 'Haikal Assiddiq', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-016', nis: '016', nama: 'M. Zaki Arsyad', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-017', nis: '017', nama: 'M. Rifki Ananda P.', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-018', nis: '018', nama: 'M. Hamdan Anugrah A.A.', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-019', nis: '019', nama: 'Rafif Ahza Ramadhan', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-020', nis: '020', nama: 'Syaswan Alif Hasan', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 2', unit: 'putra', status_aktif: true },
  { id: 's-021', nis: '021', nama: 'Uwais Al-Qorni', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-022', nis: '022', nama: 'Yoga Firmansyah', kelas_formal: 'MTs 1', kelas_madin: 'TPQ', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-023', nis: '023', nama: 'Ahmad Ulin Nuha', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-024', nis: '024', nama: 'Alfath Mey Zidhan', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-026', nis: '026', nama: 'Dzaki Pian Oktama', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-028', nis: '028', nama: 'Khoirul Iman', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-029', nis: '029', nama: 'Muhammad Kharis', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 3', unit: 'putra', status_aktif: true },
  { id: 's-031', nis: '031', nama: 'Ovhant Al-Jailani', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-032', nis: '032', nama: 'Reno Syaiful Arsyad', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-033', nis: '033', nama: 'Rifki Abdillah', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-034', nis: '034', nama: 'Rifki Badruttamam', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-036', nis: '036', nama: 'Valentino Satria R.', kelas_formal: 'MTs 3', kelas_madin: '1 Al-Ula A', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-037', nis: '037', nama: 'Adib Pradipta Irfa’I', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-038', nis: '038', nama: 'Adit Khoirul Umam', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-039', nis: '039', nama: 'Ahmad Mutohar Hibatullah', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-040', nis: '040', nama: 'Ahmad Arya Maulana', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 4', unit: 'putra', status_aktif: true },
  { id: 's-041', nis: '041', nama: 'Ahmad Riziq Maulana', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-042', nis: '042', nama: 'Dwi Nur Andhika', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-043', nis: '043', nama: 'Muhammad Anis Fadilurrohman', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-044', nis: '044', nama: 'Muhammad Asfa Al-Azhar', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-045', nis: '045', nama: 'Muhammad Faqih Al-Faros', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-046', nis: '046', nama: 'Muhammad Ihsan Adzani', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-047', nis: '047', nama: 'Muhammad Khoirul Khizam', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-048', nis: '048', nama: 'Nafis Ahmad Ma’ruf', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-049', nis: '049', nama: 'Nizam Fadhilah', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-050', nis: '050', nama: 'Radeka Julianda N.', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 5', unit: 'putra', status_aktif: true },
  { id: 's-051', nis: '051', nama: 'Restu Arya Hidayatullah', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-052', nis: '052', nama: 'Roykhan Mustofa', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-053', nis: '053', nama: 'Satria Irsyad', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-054', nis: '054', nama: 'Umar Ahmad Nasir', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-055', nis: '055', nama: 'Yusuf Khoirul Nizam', kelas_formal: 'MTs 2', kelas_madin: '1 Al-Ula B', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-056', nis: '056', nama: 'Ahmad Khoirun Na’im', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-057', nis: '057', nama: 'Ahmad Mukti Mubarok', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-058', nis: '058', nama: 'Ahmad Nasirul Azam', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-059', nis: '059', nama: 'Ahmad Syarifudin Al-Jailani', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-060', nis: '060', nama: 'Alif Ya Muhammad', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 6', unit: 'putra', status_aktif: true },
  { id: 's-061', nis: '061', nama: 'Aqso Shofa Mubarok', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-062', nis: '062', nama: 'Arga Fathan Asrori', kelas_formal: 'MA 2', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-063', nis: '063', nama: 'Azka Naufal S', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-064', nis: '064', nama: 'Dika Pranata', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-065', nis: '065', nama: 'Faiz Muzammil', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-066', nis: '066', nama: 'Farhan Riskiansyah', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-067', nis: '067', nama: 'Fasdat S', kelas_formal: 'MA 2', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-068', nis: '068', nama: 'Fernando A.Y', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-069', nis: '069', nama: 'Hafiz Khoirul Nizam', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-070', nis: '070', nama: 'Ludfan Nur Rofiq', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 7', unit: 'putra', status_aktif: true },
  { id: 's-071', nis: '071', nama: 'Muhammad Azka Syafi’i', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-072', nis: '072', nama: 'Muhammad Dzul Fahmi', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-073', nis: '073', nama: 'Muhammad Khoirul Azam', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-074', nis: '074', nama: 'Muhammad Lutfi Syakur', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-075', nis: '075', nama: 'Riski Arip P.', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-076', nis: '076', nama: 'Rizki Permana', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-077', nis: '077', nama: 'Rouf Syaibani', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-078', nis: '078', nama: 'Roykhan Miftahur R.', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-079', nis: '079', nama: 'Syarif Ahmad', kelas_formal: 'MTs 3', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-080', nis: '080', nama: 'Wahyu Nurdiansyah', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
  { id: 's-081', nis: '081', nama: 'Abid Arya Ghuna', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-082', nis: '082', nama: 'Addakhil Tafa’ulan', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-083', nis: '083', nama: 'Al-Dito Pratama', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-084', nis: '084', nama: 'Nabil Mujtaba', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-085', nis: '085', nama: 'Ahmad Dian Marzuki', kelas_formal: 'MA 2', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-086', nis: '086', nama: 'Khoiru Safiq', kelas_formal: 'MA 2', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-087', nis: '087', nama: 'Hasbi', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-088', nis: '088', nama: 'Ahmad Haikal Akbar', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-089', nis: '089', nama: 'Muhammad Ikhwan N.', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-090', nis: '090', nama: 'Fauzan Oktavian', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 9', unit: 'putra', status_aktif: true },
  { id: 's-091', nis: '091', nama: 'Deza Radita P.', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-092', nis: '092', nama: 'Muhammad Naufal A.', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-093', nis: '093', nama: 'Ahmad Fatih Kurniawan', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-094', nis: '094', nama: 'Kholid Khalfani', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-095', nis: '095', nama: 'Rahmat Efendi', kelas_formal: 'MA 3', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-096', nis: '096', nama: 'Yusuf Aditya', kelas_formal: 'MA 3', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-097', nis: '097', nama: 'Danil Ghulam', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-098', nis: '098', nama: 'Ahmad Rajest Muzakki', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-099', nis: '099', nama: 'Fathur Rohim Zuhdi', kelas_formal: 'MA 1', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-100', nis: '100', nama: 'Muhammad Akhsan N.R.', kelas_formal: 'MA 2', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 10', unit: 'putra', status_aktif: true },
  { id: 's-101', nis: '101', nama: 'Alvian Ahmad Safarudin', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-102', nis: '102', nama: 'Alzam Abid Fajri', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-103', nis: '103', nama: 'Andika Alfiano', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-105', nis: '105', nama: 'Izzul Baihaqi', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-106', nis: '106', nama: 'M. Farkhan Khoiri', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-107', nis: '107', nama: 'M. Ma’ruf', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-108', nis: '108', nama: 'M. Nur Ridho', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-109', nis: '109', nama: 'M. Zainal Asrori', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-110', nis: '110', nama: 'Miftahun Najib', kelas_formal: 'MA 2', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-111', nis: '111', nama: 'Rafael Novriansyah', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-112', nis: '112', nama: 'Ridho Syafi’i', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-113', nis: '113', nama: 'Wildan Mufarikha', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-114', nis: '114', nama: 'Azka Fairus Zabadi', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-115', nis: '115', nama: 'M. Briyan Al-Ghifari', kelas_formal: 'MA 3', kelas_madin: '4 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-116', nis: '116', nama: 'Ahmad Syaifuddin Al-Ghifari', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-117', nis: '117', nama: 'Muhammad Fadlurrohman', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-118', nis: '118', nama: 'Raka Rengga Ikhwanudin', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-119', nis: '119', nama: 'Marlis Mardani', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-120', nis: '120', nama: 'Ahmad Syahri Maulana', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-121', nis: '121', nama: 'Nadzif Fathurridho', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-122', nis: '122', nama: 'Muhammad Zimam Rifki', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-123', nis: '123', nama: 'Zul Fikar Baharudin', kelas_formal: 'MA 3', kelas_madin: 'Al-Wustho', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-124', nis: '124', nama: 'Faisal Zaki Arrafi', kelas_formal: 'MA 2', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 12', unit: 'putra', status_aktif: true },
  { id: 's-125', nis: '125', nama: 'M. Ulin Nuha M.', kelas_formal: 'MA 2', kelas_madin: '3 Al-Ula', kelompok_belajar: 'Kelompok 11', unit: 'putra', status_aktif: true },
  { id: 's-126', nis: '126', nama: 'Muhammad Asif', kelas_formal: 'MA 1', kelas_madin: '2 Al-Ula', kelompok_belajar: 'Kelompok 8', unit: 'putra', status_aktif: true },
];

export const SEED_STUDENTS: Student[] = RAW_SEED_STUDENTS.map((s) => ({
  ...s,
  pin_wali: s.pin_wali || deriveDefaultPinWali(s.nis),
}));

// 8 kegiatan harian wajib (semua diabsen berdasarkan kelompok belajar setiap hari)
export const SEED_ACTIVITIES: Activity[] = [
  {
    id: 'act-1',
    nama_kegiatan: 'Jamaah Tahajud',
    jam_mulai: '03:30',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-2',
    nama_kegiatan: 'Ngaji Shubuh',
    jam_mulai: '05:00',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-3',
    nama_kegiatan: 'Jamaah Dhuhur',
    jam_mulai: '12:00',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-4',
    nama_kegiatan: 'Jamaah Ashar',
    jam_mulai: '15:15',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-5',
    nama_kegiatan: 'Ngaji Sore',
    jam_mulai: '16:00',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-6',
    nama_kegiatan: 'Jamaah Maghrib',
    jam_mulai: '18:00',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-7',
    nama_kegiatan: 'Ngaji Maghrib',
    jam_mulai: '18:30',
    tipe_target: 'kelompok_belajar',
  },
  {
    id: 'act-8',
    nama_kegiatan: 'Jamaah Isya',
    jam_mulai: '19:30',
    tipe_target: 'kelompok_belajar',
  },
];

// 96 jadwal harian (12 guru x 8 kegiatan setiap hari untuk Kelompok 1 s/d 12)
export const SEED_SCHEDULES: Schedule[] = TEACHER_ASSIGNMENTS.flatMap(
  (teacher, tIdx) =>
    SEED_ACTIVITIES.map((act, aIdx): Schedule => ({
      id: `sch-${tIdx * SEED_ACTIVITIES.length + aIdx + 1}`,
      activity_id: act.id,
      hari: 'Setiap Hari',
      target_grup: teacher.kelompok,
      guru_utama_id: teacher.uid,
      unit: 'putra',
    }))
);

export function createSeedAttendanceLogs(): AttendanceLog[] {
  const today = getLocalDateString();
  const demoPhoto = createDemoProofDataUrl(today, '05:12', 'Kelompok 1');
  return [
    {
      id: `${today}_sch-2`,
      tanggal: today,
      activity_id: 'act-2',
      schedule_id: 'sch-2',
      target_grup: 'Kelompok 1',
      unit: 'putra',
      guru_terjadwal_id: 'guru-1',
      guru_pengisi_id: 'guru-1',
      is_pengganti: false,
      alasan_ganti: '',
      tidak_hadir: {
        's-003': 'S',
      },
      absent_ids: ['s-003'],
      foto_url: demoPhoto,
      foto_thumb: demoPhoto,
      waktu_kirim: `${today} 05:12`,
    },
  ];
}

export const SEED_OVERRIDES: ScheduleOverride[] = [];
