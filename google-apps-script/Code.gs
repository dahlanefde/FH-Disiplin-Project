/**
 * FH Disiplin — Google Apps Script Web App
 * 1. Upload Foto Bukti Kehadiran ke Google Drive (aksi default / 'upload_photo')
 * 2. Upload Arsip Tutup Buku & Alumni ke Google Drive PRIVAT (aksi 'upload_archive')
 *
 * Cara Pasang / Perbarui:
 * 1. Buka https://script.google.com -> buka proyek Apps Script FH Disiplin -> tempel seluruh kode ini.
 * 2. Klik Deploy -> Manage deployments -> Edit (ikon pensil) -> Version: New version -> Deploy.
 *    (Atau Deploy -> New deployment -> pilih tipe "Web app", Execute as: Me, Who has access: Anyone).
 * 3. Pastikan URL Web App yang berakhiran /exec terpasang di `APPS_SCRIPT_URL` pada `src/config.js`.
 *
 * CATATAN PRIVASI ARSIP:
 * Folder dan file yang dibuat melalui aksi `upload_archive` SELALU dibiarkan PRIVAT
 * (Restricted / Hanya Pemilik Akun Google Drive) — TIDAK PERNAH dibuka ke publik.
 */

var ROOT_FOLDER_NAME = 'FH_Disiplin_Foto_Absensi';
var ARCHIVE_ROOT_FOLDER_NAME = 'FH-Disiplin-Arsip';

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ error: 'Payload kosong.' });
    }

    var payload = JSON.parse(e.postData.contents);
    var action = String(payload.action || 'upload_photo').trim();

    if (action === 'upload_archive') {
      return handleArchiveUpload_(payload);
    }

    return handlePhotoUpload_(payload);
  } catch (err) {
    return jsonResponse({
      error: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * Handler bawaan upload foto bukti kehadiran (100% kompatibel dengan versi sebelumnya).
 */
function handlePhotoUpload_(payload) {
  var imageBase64 = String(payload.imageBase64 || '').trim();
  if (imageBase64.indexOf('base64,') !== -1) {
    imageBase64 = imageBase64.split('base64,')[1];
  }
  var fileName = String(payload.fileName || ('absensi_' + Date.now() + '.jpg')).trim();
  var monthFolderName = String(payload.monthFolder || '').trim() || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');

  if (!imageBase64) {
    return jsonResponse({ error: 'Data gambar base64 tidak ditemukan.' });
  }

  // Ambil / buat folder induk dan subfolder bulan (YYYY-MM)
  var rootFolder = getOrCreateFolder_(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
  var monthFolder = getOrCreateFolder_(rootFolder, monthFolderName);

  // Hapus file lama dengan nama identik agar upload ulang / revisi absen tidak menumpuk duplikat
  var existingFiles = monthFolder.getFilesByName(fileName);
  while (existingFiles.hasNext()) {
    existingFiles.next().setTrashed(true);
  }

  var bytes = Utilities.base64Decode(imageBase64);
  var blob = Utilities.newBlob(bytes, 'image/jpeg', fileName);
  var file = monthFolder.createFile(blob);

  // Izinkan pratinjau langsung bagi pemegang tautan (khusus foto bukti absensi)
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  var fileId = file.getId();
  // URL gambar langsung agar tampil stabil di <img> browser maupun dibuka tab baru
  var directImageUrl = 'https://lh3.googleusercontent.com/d/' + fileId;

  return jsonResponse({
    id: fileId,
    url: directImageUrl,
    fileUrl: directImageUrl,
    webViewLink: file.getUrl()
  });
}

/**
 * Handler upload arsip tutup buku periode & data alumni ke Google Drive PRIVAT.
 * KEAMANAN MUTLAK: JANGAN PERNAH memanggil setSharing(ANYONE_WITH_LINK) di fungsi ini.
 */
function handleArchiveUpload_(payload) {
  var filesInput = payload.files;
  if (!filesInput || !Array.isArray(filesInput) || filesInput.length === 0) {
    return jsonResponse({
      success: false,
      ok: false,
      error: 'Daftar file arsip kosong.'
    });
  }

  var rawSegments = [];
  if (Array.isArray(payload.folderPath) && payload.folderPath.length > 0) {
    rawSegments = payload.folderPath;
  } else {
    rawSegments.push(ARCHIVE_ROOT_FOLDER_NAME);
    if (payload.periodFolder) rawSegments.push(String(payload.periodFolder));
    if (payload.programFolder) rawSegments.push(String(payload.programFolder));
  }

  // Pastikan selalu berada di bawah folder induk arsip
  var segments = [];
  for (var i = 0; i < rawSegments.length; i++) {
    var seg = sanitizeDriveName_(rawSegments[i]);
    if (seg) segments.push(seg);
  }
  if (segments.length === 0 || segments[0] !== ARCHIVE_ROOT_FOLDER_NAME) {
    segments.unshift(ARCHIVE_ROOT_FOLDER_NAME);
  }

  // Buat / buka struktur folder secara bertingkat (tetap PRIVAT / Restricted bawaan Drive)
  var currentFolder = DriveApp.getRootFolder();
  for (var j = 0; j < segments.length; j++) {
    currentFolder = getOrCreateFolder_(currentFolder, segments[j]);
  }

  var uploadedFiles = [];
  for (var k = 0; k < filesInput.length; k++) {
    var item = filesInput[k] || {};
    var safeName = sanitizeDriveName_(item.name);
    if (!safeName) {
      continue;
    }

    var mimeType = String(item.mimeType || 'text/plain;charset=utf-8').trim();
    var content = typeof item.content === 'string' ? item.content : String(item.content || '');

    // Perbarui jika file dengan nama sama sudah ada agar tidak menumpuk duplikat
    var existingIterator = currentFolder.getFilesByName(safeName);
    var savedFile = null;
    if (existingIterator.hasNext()) {
      var existing = existingIterator.next();
      // Buang salinan berlebih jika sempat ada lebih dari satu
      while (existingIterator.hasNext()) {
        existingIterator.next().setTrashed(true);
      }
      try {
        existing.setContent(content);
        savedFile = existing;
      } catch (updateErr) {
        existing.setTrashed(true);
        savedFile = currentFolder.createFile(safeName, content, mimeType);
      }
    } else {
      savedFile = currentFolder.createFile(safeName, content, mimeType);
    }

    uploadedFiles.push({
      name: savedFile.getName(),
      url: savedFile.getUrl()
    });
  }

  if (uploadedFiles.length === 0) {
    return jsonResponse({
      success: false,
      ok: false,
      error: 'Tidak ada file valid yang berhasil disimpan ke Google Drive.'
    });
  }

  return jsonResponse({
    success: true,
    ok: true,
    folderUrl: currentFolder.getUrl(),
    folderId: currentFolder.getId(),
    files: uploadedFiles
  });
}

function sanitizeDriveName_(raw) {
  var cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\.{2,}/g, '.')
    .trim();
  if (cleaned.length > 120) {
    cleaned = cleaned.substring(0, 120).trim();
  }
  return cleaned;
}

function getOrCreateFolder_(parentFolder, name) {
  var iterator = parentFolder.getFoldersByName(name);
  if (iterator.hasNext()) {
    return iterator.next();
  }
  return parentFolder.createFolder(name);
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
