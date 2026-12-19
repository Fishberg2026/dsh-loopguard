# Print the secret of one Windows Credential Manager generic credential (for longtask_bench.mjs --key-cred).
import ctypes, sys
from ctypes import wintypes

class CREDENTIAL(ctypes.Structure):
    _fields_ = [('Flags', wintypes.DWORD), ('Type', wintypes.DWORD), ('TargetName', wintypes.LPWSTR), ('Comment', wintypes.LPWSTR),
                ('LastWritten', wintypes.FILETIME), ('CredentialBlobSize', wintypes.DWORD), ('CredentialBlob', ctypes.POINTER(ctypes.c_ubyte)),
                ('Persist', wintypes.DWORD), ('AttributeCount', wintypes.DWORD), ('Attributes', ctypes.c_void_p),
                ('TargetAlias', wintypes.LPWSTR), ('UserName', wintypes.LPWSTR)]

advapi = ctypes.WinDLL('advapi32', use_last_error=True)
pointer = ctypes.POINTER(CREDENTIAL)()
if not advapi.CredReadW(sys.argv[1], 1, 0, ctypes.byref(pointer)):
    sys.exit('credential not found')
blob = bytes(pointer.contents.CredentialBlob[:pointer.contents.CredentialBlobSize])
advapi.CredFree(pointer)
text = blob.decode('utf-16-le') if len(blob) % 2 == 0 and b'\x00' in blob else blob.decode('utf-8')
sys.stdout.write(text.strip())
