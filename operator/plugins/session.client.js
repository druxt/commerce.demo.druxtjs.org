// Keeps the signed-in console attached to its session, and forgets the role
// check when the account changes. Signed out, it hears nothing more of the
// session.
export default ({ store }) => {
  if (store.state.auth && store.state.auth.loggedIn) store.dispatch('session/attach')
  store.watch(
    (s) => (s.auth || {}).loggedIn,
    (loggedIn) => {
      store.commit('operator/reset')
      store.dispatch(loggedIn ? 'session/attach' : 'session/detach')
    }
  )
}
