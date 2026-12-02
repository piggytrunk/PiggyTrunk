import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:piggytrunk/services/email_service.dart';

class GoogleAuthService {
  final SupabaseClient _supabase = Supabase.instance.client;

  static const String webClientId = '1011881228900-5h8q2u45cv9p8vurqu70e032fb8hjon7.apps.googleusercontent.com';
  static const String androidClientId = '1011881228900-de0pk92lqv378o0t06kc6227arog3kh0.apps.googleusercontent.com';

  /// Creates a platform-appropriate GoogleSignIn instance:
  /// - Web uses `clientId` only (must NOT pass `serverClientId`).
  /// - Android matches via Package Name + SHA-1 and uses `serverClientId` only (must NOT pass `clientId`).
  static GoogleSignIn createGoogleSignIn() {
    return GoogleSignIn(
      clientId: kIsWeb ? webClientId : null,
      serverClientId: kIsWeb ? null : webClientId,
      scopes: const ['email', 'profile'],
    );
  }

  static String _formatGoogleSignInError(Object error) {
    final msg = error.toString();
    if (msg.contains('ApiException: 10') || msg.contains('DEVELOPER_ERROR')) {
      return 'Google Sign-In configuration error (ApiException 10). Please verify the Android package name and SHA-1 fingerprint in Google Cloud Console.';
    }
    if (msg.contains('ApiException: 7') || msg.contains('NETWORK_ERROR')) {
      return 'Network error during Google Sign-In. Please check your internet connection.';
    }
    return 'Google Sign-In failed: $msg';
  }

  /// Sign in with Google Auth natively or fallback smoothly
  Future<Map<String, dynamic>> signInWithGoogle({
    String? targetRole,
    bool isSignUpMode = false,
  }) async {
    try {
      final GoogleSignIn googleSignIn = createGoogleSignIn();

      // Force account chooser by signing out previous local google session
      try {
        await googleSignIn.signOut();
      } catch (_) {}

      GoogleSignInAccount? googleUser;
      Object? googleErr;
      try {
        googleUser = await googleSignIn.signIn();
      } catch (e) {
        googleErr = e;
        debugPrint('GoogleSignIn exception: $e');
      }

      if (googleUser == null) {
        if (!kIsWeb) {
          if (googleErr != null) {
            return {
              'success': false,
              'canceled': false,
              'message': _formatGoogleSignInError(googleErr),
            };
          }
          return {
            'success': false,
            'canceled': true,
            'message': 'Google Sign-In was canceled.',
          };
        }

        // On Web only, try Supabase OAuth redirect fallback
        try {
          final bool oAuthStarted = await _supabase.auth.signInWithOAuth(
            OAuthProvider.google,
            redirectTo: '${Uri.base.origin}/',
          );
          if (oAuthStarted) {
            final user = _supabase.auth.currentUser;
            if (user != null && user.email != null) {
              final String email = user.email!;
              final String fullName = user.userMetadata?['full_name'] ??
                  user.userMetadata?['name'] ??
                  email.split('@').first;
              return await _processGoogleUser(
                email: email,
                targetRole: targetRole,
                fullName: fullName,
                isSignUpMode: isSignUpMode,
              );
            }
          }
        } catch (oauthEx) {
          debugPrint('Supabase signInWithOAuth exception: $oauthEx');
        }

        return {
          'success': false,
          'canceled': googleErr == null,
          'message': googleErr != null
              ? _formatGoogleSignInError(googleErr)
              : 'Google Sign-In was canceled.',
        };
      }

      final String email = googleUser.email.trim().toLowerCase();
      final String fullName = googleUser.displayName ?? email.split('@').first;

      Map<String, dynamic>? preExistingUser;
      try {
        preExistingUser = await _supabase
            .from('app_users')
            .select('user_id, status, role, name, supabase_user_id')
            .ilike('email', email)
            .maybeSingle();
      } catch (_) {}

      if (!isSignUpMode && preExistingUser == null) {
        return {
          'success': true,
          'is_new_user': true,
          'email': email,
          'name': fullName,
        };
      }

      if (isSignUpMode && preExistingUser != null) {
        final existingStatus = (preExistingUser['status'] ?? '').toString().toLowerCase();
        if (existingStatus == 'active' || existingStatus == 'approved') {
          return {
            'success': false,
            'message': 'An account with this Google email already exists. Please sign in instead.',
          };
        }
      }

      final GoogleSignInAuthentication googleAuth = await googleUser.authentication;
      final idToken = googleAuth.idToken;
      final accessToken = googleAuth.accessToken;

      if (idToken == null || idToken.isEmpty) {
        return {
          'success': false,
          'message':
              'Google Sign-In did not return an ID token. Please verify the Android SHA-1 fingerprint and Web Client ID in Google Cloud Console.',
        };
      }

      try {
        await _supabase.auth.signInWithIdToken(
          provider: OAuthProvider.google,
          idToken: idToken,
          accessToken: accessToken,
        );
      } catch (tokenErr) {
        debugPrint('Supabase signInWithIdToken error: $tokenErr');
        final errStr = tokenErr.toString();
        if (errStr.toLowerCase().contains('nonce')) {
          return {
            'success': false,
            'message':
                'Supabase rejected the Google ID token (nonce check). Enable "Skip nonce checks" under Supabase Auth -> Providers -> Google.',
          };
        }
        return {
          'success': false,
          'message':
              'Unable to authenticate with Supabase using Google ($errStr). Please verify your Google Provider Client ID in Supabase.',
        };
      }

      if (_supabase.auth.currentSession == null || _supabase.auth.currentUser == null) {
        return {
          'success': false,
          'message': 'Google authentication succeeded, but no Supabase session was created.',
        };
      }

      return await _processGoogleUser(
        email: email,
        targetRole: targetRole,
        fullName: fullName,
        isSignUpMode: isSignUpMode,
        wasPreExisting: preExistingUser != null,
      );
    } catch (e) {
      return {
        'success': false,
        'message': 'Google Sign-In error: ${e.toString()}',
      };
    }
  }

  String _toUuid(String str) {
    final String? authId = _supabase.auth.currentUser?.id;
    if (authId != null && authId.contains('-')) {
      return authId;
    }
    final rawHex = str.codeUnits.map((b) => b.toRadixString(16).padLeft(2, '0')).join().padRight(32, '0');
    final s = rawHex.substring(0, 32);
    return '${s.substring(0, 8)}-${s.substring(8, 12)}-4${s.substring(13, 16)}-a${s.substring(17, 20)}-${s.substring(20, 32)}';
  }

  /// Process Google User: Auto-detect existing role or flag for new user role selection
  Future<Map<String, dynamic>> _processGoogleUser({
    required String email,
    String? targetRole,
    String? fullName,
    bool isSignUpMode = false,
    bool wasPreExisting = false,
  }) async {
    try {
      final cleanEmail = email.trim().toLowerCase();
      final nameToUse = (fullName != null && fullName.isNotEmpty)
          ? fullName
          : cleanEmail.split('@').first;

      final String? authId = _supabase.auth.currentUser?.id;
      final String validGoogleUuid = (authId != null && authId.contains('-'))
          ? authId
          : _toUuid(cleanEmail);

      Map<String, dynamic>? existingUser;
      try {
        existingUser = await _supabase
            .from('app_users')
            .select('user_id, status, role, name')
            .or('email.ilike.$cleanEmail,supabase_user_id.eq.$validGoogleUuid')
            .maybeSingle();
      } catch (_) {}

      // If user does not exist in database yet
      if (existingUser == null) {
        if (targetRole != null && targetRole.isNotEmpty) {
          return await completeGoogleRegistration(
            email: cleanEmail,
            selectedRole: targetRole,
            fullName: nameToUse,
          );
        }

        return {
          'success': true,
          'is_new_user': true,
          'email': cleanEmail,
          'name': nameToUse,
        };
      }

      // User exists: auto-detect and return registered role & status
      final String currentRole = (existingUser['role'] ?? 'hog_raiser').toString();
      final String currentStatus = (existingUser['status'] ?? 'Pending').toString();
      final existingUserId = existingUser['user_id'];

      if (isSignUpMode && targetRole != null && targetRole.isNotEmpty) {
        final statusLower = currentStatus.toLowerCase();
        if (!wasPreExisting || statusLower == 'pending') {
          return await completeGoogleRegistration(
            email: cleanEmail,
            selectedRole: targetRole,
            fullName: nameToUse,
            cleanStaleRaiserRow: !wasPreExisting &&
                targetRole != 'hog_raiser' &&
                targetRole != 'raiser',
          );
        }
        return {
          'success': false,
          'message': 'An account with this Google email already exists. Please sign in instead.',
        };
      }

      // Link supabase_user_id if not linked yet
      try {
        await _supabase
            .from('app_users')
            .update({'supabase_user_id': validGoogleUuid})
            .eq('user_id', existingUserId);
      } catch (_) {}

      // Always ensure Google Display Name is synced
      if (nameToUse.isNotEmpty && nameToUse != cleanEmail.split('@').first) {
        try {
          await _supabase
              .from('app_users')
              .update({'name': nameToUse})
              .eq('user_id', existingUserId);
        } catch (_) {}
      }

      return {
        'success': true,
        'is_new_user': false,
        'email': cleanEmail,
        'name': existingUser['name'] ?? nameToUse,
        'role': currentRole,
        'status': currentStatus,
      };
    } catch (e) {
      return {
        'success': false,
        'message': 'Error processing Google account: ${e.toString()}',
      };
    }
  }

  /// Complete Google Registration with selected role
  Future<Map<String, dynamic>> completeGoogleRegistration({
    required String email,
    required String selectedRole,
    String? fullName,
    bool cleanStaleRaiserRow = false,
  }) async {
    try {
      final cleanEmail = email.trim().toLowerCase();
      final nameToUse = (fullName != null && fullName.isNotEmpty)
          ? fullName
          : cleanEmail.split('@').first;

      final String? authId = _supabase.auth.currentUser?.id;
      final String validGoogleUuid = (authId != null && authId.contains('-'))
          ? authId
          : _toUuid(cleanEmail);

      dynamic newUserId;
      Object? lastDbError;
      try {
        final insertedUser = await _supabase.from('app_users').upsert({
          'supabase_user_id': validGoogleUuid,
          'email': cleanEmail,
          'name': nameToUse,
          'role': selectedRole,
          'status': 'Pending',
        }, onConflict: 'email').select('user_id').single();

        newUserId = insertedUser['user_id'];
      } catch (insertErr) {
        lastDbError = insertErr;
        debugPrint('app_users upsert notice: $insertErr');
        try {
          final fetchedUser = await _supabase
              .from('app_users')
              .select('user_id')
              .ilike('email', cleanEmail)
              .maybeSingle();
          if (fetchedUser != null) {
            newUserId = fetchedUser['user_id'];
            try {
              await _supabase.from('app_users').update({
                'supabase_user_id': validGoogleUuid,
                'name': nameToUse,
                'role': selectedRole,
                'status': 'Pending',
              }).eq('user_id', newUserId);
            } catch (_) {}
          }
        } catch (_) {}
      }

      if (newUserId == null) {
        return {
          'success': false,
          'message':
              'Could not save your registration for admin verification (${lastDbError ?? 'database permission error'}). Please try again.',
        };
      }

      if (cleanStaleRaiserRow) {
        try {
          await _supabase.from('hog_raisers').delete().eq('user_id', newUserId);
        } catch (_) {}
      }

      if (selectedRole == 'hog_raiser' || selectedRole == 'raiser') {
        try {
          await _supabase.from('hog_raisers').upsert({
            'user_id': newUserId,
            'name': nameToUse,
            'email': cleanEmail,
            'phone': 'N/A',
            'address': 'N/A',
            'status': 'Inactive',
            'account_status': 'Pending',
            'pig_type': 'N/A',
            'lifecycle_stage': 'N/A',
          }, onConflict: 'user_id');
        } catch (raiserErr) {
          debugPrint('Hog raiser auto-create notice: $raiserErr');
        }
      } else if (selectedRole == 'partner' || selectedRole == 'investor') {
        try {
          await _supabase.from('partner_investors').upsert({
            'user_id': newUserId,
          }, onConflict: 'user_id');
        } catch (partnerErr) {
          debugPrint('Partner investor auto-create notice: $partnerErr');
        }
      } else if (selectedRole == 'cashier') {
        try {
          await _supabase.from('cashiers').upsert({
            'user_id': newUserId,
            'status': 'Pending',
            'date_hired': DateTime.now().toIso8601String().split('T').first,
          }, onConflict: 'user_id');
        } catch (cashierErr) {
          debugPrint('Cashier auto-create notice: $cashierErr');
        }
      }

      try {
        await _supabase.auth.updateUser(
          UserAttributes(data: {'role': selectedRole, 'full_name': nameToUse}),
        );
      } catch (_) {}

      // Send or Update Notification to Admin Web
      try {
        final String roleDisplay = selectedRole == 'hog_raiser' || selectedRole == 'raiser'
            ? 'Hog Raiser'
            : (selectedRole == 'partner' || selectedRole == 'investor' ? 'Partner Investor' : 'Cashier');
        final existingNotifs = await _supabase
            .from('admin_notifications')
            .select('notification_id')
            .eq('type', 'user_registration')
            .or('metadata->>email.ilike.$cleanEmail,message.ilike.%$cleanEmail%');

        if (existingNotifs.isNotEmpty) {
          final notifId = existingNotifs.first['notification_id'];
          await _supabase.from('admin_notifications').update({
            'title': 'New User Registration',
            'message': '$nameToUse ($cleanEmail) registered as $roleDisplay and is pending approval.',
            'is_read': false,
            'metadata': {
              'user_id': newUserId,
              'email': cleanEmail,
              'name': nameToUse,
              'role': selectedRole,
            },
          }).eq('notification_id', notifId);
        } else {
          await _supabase.from('admin_notifications').insert({
            'title': 'New User Registration',
            'message': '$nameToUse ($cleanEmail) registered as $roleDisplay and is pending approval.',
            'type': 'user_registration',
            'is_read': false,
            'metadata': {
              'user_id': newUserId,
              'email': cleanEmail,
              'name': nameToUse,
              'role': selectedRole,
            },
          });
        }
      } catch (notifErr) {
        debugPrint('Admin notification insert/update notice: $notifErr');
      }

      // Trigger Registration Email via backend API before caller signs out
      try {
        await EmailService()
            .sendRegistrationEmail(
              recipientEmail: cleanEmail,
              recipientName: nameToUse,
              role: selectedRole,
            )
            .timeout(const Duration(seconds: 15), onTimeout: () => false);
      } catch (emailErr) {
        debugPrint('Email send notice: $emailErr');
      }

      return {
        'success': true,
        'is_new_user': true,
        'email': cleanEmail,
        'name': nameToUse,
        'role': selectedRole,
        'status': 'Pending',
      };
    } catch (e) {
      return {
        'success': false,
        'message': 'Failed to complete registration: ${e.toString()}',
      };
    }
  }
}
